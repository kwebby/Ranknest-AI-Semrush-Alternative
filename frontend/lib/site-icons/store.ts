import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";
import { fetchPublicBytes } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut } from "@/lib/http/robots";
import { iconLinks, iconType, MAX_ICON_BYTES, type IconType } from "./image";

/**
 * Each website's own icon, fetched once from that website and kept in the app's data folder. No icon
 * service is involved, so nobody else learns which sites a user looks at. Every request goes through
 * lib/http/publicUrl, which refuses private and local addresses on every hop, and a site whose robots.txt names this app
 * is left alone (lib/http/robots). Server-only.
 */

const DAY = 86_400_000;
const KEEP = 60 * DAY;
/** A site with no icon, or that didn't answer, is tried again after this long. */
const RETRY = 3 * DAY;
const MAX_FILES = 5_000;
const AT_ONCE = 4;
const MAX_WAITING = 200;

export interface SiteIcon { buf: Buffer; type: IconType }
/** found: here it is. none: this site has no usable icon. unknown: not looked up yet (cachedOnly), or too busy to look now. */
export type IconAnswer = { state: "found"; icon: SiteIcon } | { state: "none" } | { state: "unknown" };

const folder = () => path.join(dataDir(), "site-icons");
const fileFor = (host: string) => path.join(folder(), createHash("sha256").update(host).digest("hex").slice(0, 32));

async function read(host: string): Promise<{ answer: IconAnswer; fresh: boolean }> {
  try {
    const file = fileFor(host), [buf, info] = await Promise.all([fs.readFile(file), fs.stat(file)]);
    const age = Date.now() - info.mtimeMs, type = iconType(buf);
    return type ? { answer: { state: "found", icon: { buf, type } }, fresh: age < KEEP } : { answer: { state: "none" }, fresh: age < RETRY };
  } catch {
    return { answer: { state: "unknown" }, fresh: false };
  }
}

let writes = 0;
async function write(host: string, buf: Buffer) {
  try {
    await fs.mkdir(folder(), { recursive: true });
    const file = fileFor(host), temp = `${file}.${process.pid}.${(writes += 1)}`;
    await fs.writeFile(temp, buf);
    await fs.rename(temp, file);
    if (writes % 100 === 1) await trim();
  } catch { /* the icon still shows this time; it's fetched again next time */ }
}

/** Keeps the folder to a sensible size by dropping the icons fetched longest ago. */
async function trim() {
  const names = await fs.readdir(folder());
  if (names.length <= MAX_FILES) return;
  const files = await Promise.all(names.map(async (n) => ({ n, at: (await fs.stat(path.join(folder(), n)).catch(() => null))?.mtimeMs ?? 0 })));
  files.sort((a, b) => a.at - b.at);
  await Promise.all(files.slice(0, files.length - MAX_FILES).map((f) => fs.rm(path.join(folder(), f.n), { force: true })));
}

let running = 0;
const queue: (() => void)[] = [];
async function takeTurn<T>(go: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((next) => queue.push(next));
  else running += 1;
  try {
    return await go();
  } finally {
    const next = queue.shift();
    if (next) next(); // hands this turn straight to the next one, so the count stays the same
    else running -= 1;
  }
}

async function download(host: string): Promise<SiteIcon | null> {
  const signal = AbortSignal.timeout(12_000);
  let page: Awaited<ReturnType<typeof fetchSite>> = null;
  for (const address of [`https://${host}/`, `https://www.${host}/`]) {
    page = await fetchSite(address, { maxBytes: 250_000, truncate: true, timeoutMs: 6_000, signal, accept: "text/html" });
    if (page || host.split(".").length > 2) break;
  }
  const links = page && /html/i.test(page.contentType ?? "") ? iconLinks(page.buf.toString("utf8"), page.url) : [`https://${host}/favicon.ico`];
  for (const link of links) {
    // The icon of a site that keeps us out isn't fetched around its robots.txt.
    if (await keepsUsOut(link)) continue;
    const got = await fetchPublicBytes(link, { maxBytes: MAX_ICON_BYTES, timeoutMs: 5_000, signal, accept: "image/*" });
    const type = got && iconType(got.buf);
    if (got && type) return { buf: got.buf, type };
    if (signal.aborted) break;
  }
  return null;
}

const inFlight = new Map<string, Promise<IconAnswer>>();

/**
 * A website's icon. With `cachedOnly`, only an icon that's already saved: nothing is contacted. Text an
 * AI wrote must use that, because the host it names could be a message to whoever runs that site.
 */
export async function getSiteIcon(host: string, opts: { cachedOnly?: boolean } = {}): Promise<IconAnswer> {
  const saved = await read(host);
  if (saved.fresh || opts.cachedOnly) return saved.answer;
  let job = inFlight.get(host);
  if (!job) {
    if (inFlight.size >= MAX_WAITING) return saved.answer;
    job = takeTurn(async (): Promise<IconAnswer> => {
      const icon = await download(host);
      if (icon) { await write(host, icon.buf); return { state: "found", icon }; }
      // Keep showing an older icon when the site can't be reached now. Its time is reset, so it isn't retried on every view.
      if (saved.answer.state === "found") { await write(host, saved.answer.icon.buf); return saved.answer; }
      await write(host, Buffer.from("none"));
      return { state: "none" };
    }).finally(() => inFlight.delete(host));
    inFlight.set(host, job);
  }
  return job;
}
