/**
 * Short-lived store of render-ready HTML documents: the input of the PDF print bridge
 * (lib/pdf/print.ts) and of the in-app report preview.
 *
 *   <data>/reports-render/<docId>/doc.html     the document, exactly as the render route serves it
 *   <data>/reports-render/<docId>/meta.json    { createdAt, bytes } — written last, so a folder
 *                                              without it is a half-written doc and is never served
 *   <data>/reports-render/<docId>/t-<sha256>   one file per render token, holding its expiry
 *
 * Why tokens: GET /api/reports/render/<docId> serves client data (crawled pages, AI text, the
 * user's branding), and a docId turns up in Library rows and logs. So every fetch needs a token
 * minted here for that one fetch: the hidden browser that prints gets its own per print, a
 * preview frame its own. A token is spent by the first request that presents it — claimed by
 * renaming its file away, which exactly one request can win, even across processes — and lapses
 * after RENDER_TOKEN_TTL_MS unused. Only its hash is on disk, so reading the folder hands out
 * nothing.
 *
 * Why short-lived: these are render inputs, not deliverables. The PDF goes to the Library; the
 * HTML is swept RENDER_DOC_TTL_MS after it was made. Not a backup FILE_AREAS folder on purpose.
 *
 * Under SEOFY_DATA_DIR (dataDir()) — never public/ or process.cwd(), which sit inside the signed
 * app bundle. No database: pg() may be null and nothing here needs it. Server-only.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";

/** A document is served for an hour after it was made, then swept. */
export const RENDER_DOC_TTL_MS = 60 * 60_000;
/** An unspent token lapses after ten minutes (and never outlives its document). */
export const RENDER_TOKEN_TTL_MS = 10 * 60_000;
/** A report with embedded fonts, a logo and a long appendix is a few MB; this is a runaway guard. */
export const RENDER_DOC_MAX_BYTES = 40 * 1024 * 1024;

/** 16 random bytes, hex. */
const DOC_ID_RE = /^[a-f0-9]{32}$/;
/** 32 random bytes, base64url. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/**
 * Sweeps. Nothing else in the app visits this folder, and an expired report must not sit on disk
 * for days just because no one printed since, so one runs:
 *   - when the server first loads this module, for what an earlier run left behind;
 *   - along with creating a document, minting a token or serving one, at most this often;
 *   - on a timer while the server runs, due when the oldest document left turns an hour old, so
 *     the last report of the day goes too.
 * A document still young when the app quit waits for the next start that loads this module;
 * past its hour the route refuses it all the same (getRenderDoc checks the age itself).
 */
const SWEEP_EVERY_MS = 5 * 60_000;
/** The timer fires this long after a document's hour is up, so the sweep it runs finds it expired. */
const SWEEP_LATE_MS = 5_000;

let lastSweep = 0;
let sweepTimer: ReturnType<typeof setTimeout> | null = null;
let sweepTimerDue = Infinity;

async function maybeSweep(now: number): Promise<void> {
  if (now - lastSweep <= SWEEP_EVERY_MS) return;
  await sweepNow(now);
}

/** Sweep, then time the next sweep for the oldest document left. Never throws: housekeeping never blocks a print. */
async function sweepNow(now: number): Promise<void> {
  lastSweep = now;
  try {
    const { oldest } = await sweep(now);
    if (oldest !== null) sweepBy(oldest + RENDER_DOC_TTL_MS);
  } catch {
    /* the next one tries again */
  }
}

/** Make sure a sweep runs once wall-clock time `at` has passed. One timer at a time, the earliest. */
function sweepBy(at: number): void {
  const due = Math.max(at + SWEEP_LATE_MS, Date.now() + 1000);
  if (sweepTimer && sweepTimerDue <= due) return;
  if (sweepTimer) clearTimeout(sweepTimer);
  sweepTimerDue = due;
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    sweepTimerDue = Infinity;
    void sweepNow(Date.now());
  }, due - Date.now());
  (sweepTimer as { unref?: () => void }).unref?.(); // never what keeps the server, or a test run, alive
}

export function renderDocsDir(): string {
  return path.join(dataDir(), "reports-render");
}

export function isRenderDocId(value: unknown): value is string {
  return typeof value === "string" && DOC_ID_RE.test(value);
}

export function isRenderToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

/** The app-relative URL that serves a document once, for a preview frame or a browser print. */
export function renderDocUrl(docId: string, token: string): string {
  return `/api/reports/render/${docId}?t=${encodeURIComponent(token)}`;
}

function docDir(docId: string): string {
  return path.join(renderDocsDir(), docId);
}

function tokenFile(docId: string, token: string): string {
  return path.join(docDir(docId), `t-${createHash("sha256").update(token).digest("hex")}`);
}

interface DocMeta {
  createdAt: number;
  bytes: number;
}

async function readMeta(docId: string): Promise<DocMeta | null> {
  try {
    const meta = JSON.parse(await readFile(path.join(docDir(docId), "meta.json"), "utf8")) as Partial<DocMeta>;
    return typeof meta.createdAt === "number" && Number.isFinite(meta.createdAt)
      ? { createdAt: meta.createdAt, bytes: Number(meta.bytes) || 0 }
      : null;
  } catch {
    return null;
  }
}

/** Past its hour — or stamped further in the future than an hour, which only a broken clock writes. */
function expired(meta: DocMeta, now: number): boolean {
  return now - meta.createdAt > RENDER_DOC_TTL_MS || meta.createdAt - now > RENDER_DOC_TTL_MS;
}

async function mintToken(docId: string, meta: DocMeta, now: number, ttlMs: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = Math.min(now + Math.max(1, ttlMs), meta.createdAt + RENDER_DOC_TTL_MS);
  await writeFile(tokenFile(docId, token), String(expiresAt), { mode: 0o600, flag: "wx" });
  return token;
}

/**
 * Store one document and mint its first render token. The HTML must already be self-contained
 * (inline CSS, data: images and fonts): the render route allows nothing else to load.
 */
export async function createRenderDoc(
  html: string,
  opts: { now?: number } = {},
): Promise<{ docId: string; token: string; expiresAt: string }> {
  if (typeof html !== "string" || !html) throw new Error("A render document needs its HTML.");
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > RENDER_DOC_MAX_BYTES) throw new Error(`That document is too large to print (${Math.round(bytes / 1048576)} MB).`);
  const now = opts.now ?? Date.now();
  await maybeSweep(now);
  const docId = randomBytes(16).toString("hex");
  const dir = docDir(docId);
  await mkdir(renderDocsDir(), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  try {
    await writeFile(path.join(dir, "doc.html"), html, { mode: 0o600 });
    const meta: DocMeta = { createdAt: now, bytes };
    await writeFile(path.join(dir, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
    const token = await mintToken(docId, meta, now, RENDER_TOKEN_TTL_MS);
    sweepBy(Date.now() + RENDER_DOC_TTL_MS); // by the wall clock, whatever `now` the caller passed
    return { docId, token, expiresAt: new Date(now + RENDER_DOC_TTL_MS).toISOString() };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Another single-use token for a document that is still there — one per print, or per preview
 * load. Null when the docId is malformed, unknown or past its hour.
 */
export async function issueRenderToken(
  docId: string,
  opts: { ttlMs?: number; now?: number } = {},
): Promise<string | null> {
  if (!isRenderDocId(docId)) return null;
  const now = opts.now ?? Date.now();
  await maybeSweep(now);
  const meta = await readMeta(docId);
  if (!meta || expired(meta, now)) return null;
  try {
    return await mintToken(docId, meta, now, opts.ttlMs ?? RENDER_TOKEN_TTL_MS);
  } catch {
    return null; // swept between the read and the write
  }
}

export type RenderDocLookup = { ok: true; html: string } | { ok: false; reason: "not_found" | "bad_token" };

/**
 * The document behind a docId, if `token` is one of its unspent, unexpired tokens. Spends the
 * token either way once it is found: a token presented late is gone, not retried.
 */
export async function getRenderDoc(docId: string, token: string, opts: { now?: number } = {}): Promise<RenderDocLookup> {
  if (!isRenderDocId(docId)) return { ok: false, reason: "not_found" };
  const now = opts.now ?? Date.now();
  await maybeSweep(now);
  const meta = await readMeta(docId);
  if (!meta) return { ok: false, reason: "not_found" };
  if (expired(meta, now)) {
    await deleteRenderDoc(docId);
    return { ok: false, reason: "not_found" };
  }
  if (!isRenderToken(token)) return { ok: false, reason: "bad_token" };
  // The claim is a rename, not an unlink: on APFS several concurrent unlinks of one name can all
  // report success, while exactly one rename of it wins.
  const claimed = path.join(docDir(docId), `spent-${randomBytes(8).toString("hex")}`);
  try {
    await rename(tokenFile(docId, token), claimed);
  } catch {
    return { ok: false, reason: "bad_token" };
  }
  let expiresAt = 0;
  try {
    expiresAt = Number(await readFile(claimed, "utf8"));
  } catch {
    /* unreadable counts as expired */
  } finally {
    await unlink(claimed).catch(() => undefined);
  }
  if (!(expiresAt >= now)) return { ok: false, reason: "bad_token" };
  try {
    return { ok: true, html: await readFile(path.join(docDir(docId), "doc.html"), "utf8") };
  } catch {
    return { ok: false, reason: "not_found" };
  }
}

/** Withdraw a token that was minted but will not be used (a print that failed before loading). */
export async function revokeRenderToken(docId: string, token: string): Promise<void> {
  if (!isRenderDocId(docId) || !isRenderToken(token)) return;
  await unlink(tokenFile(docId, token)).catch(() => undefined);
}

/** Remove a document and its tokens now, e.g. once its PDF is in the Library. */
export async function deleteRenderDoc(docId: string): Promise<boolean> {
  if (!isRenderDocId(docId)) return false;
  try {
    await rm(docDir(docId), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove every document past its hour. A folder without a readable meta.json (a write that died
 * half-way) goes by its own age instead. Anything in reports-render/ that is not a docId folder is
 * not ours to judge and is left alone. Returns how many documents went.
 */
export async function sweepRenderDocs(opts: { now?: number } = {}): Promise<number> {
  return (await sweep(opts.now ?? Date.now())).removed;
}

/** sweepRenderDocs, plus when the oldest document it left was made (null when none is left). */
async function sweep(now: number): Promise<{ removed: number; oldest: number | null }> {
  let names: string[];
  try {
    names = await readdir(renderDocsDir());
  } catch {
    return { removed: 0, oldest: null };
  }
  let removed = 0;
  let oldest: number | null = null;
  for (const name of names) {
    if (!isRenderDocId(name)) continue;
    const meta = await readMeta(name);
    let madeAt: number;
    try {
      madeAt = meta ? meta.createdAt : (await stat(docDir(name))).mtimeMs;
    } catch {
      continue;
    }
    const stale = meta ? expired(meta, now) : now - madeAt > RENDER_DOC_TTL_MS;
    if (stale) {
      if (await deleteRenderDoc(name)) removed++;
    } else {
      oldest = oldest === null ? madeAt : Math.min(oldest, madeAt);
    }
  }
  return { removed, oldest };
}

// What an earlier run left behind goes as soon as the server loads this module, not at its first
// print. Not while `next build` loads it to read the route's config: that is the build machine.
if (process.env.NEXT_PHASE !== "phase-production-build") void sweepNow(Date.now());
