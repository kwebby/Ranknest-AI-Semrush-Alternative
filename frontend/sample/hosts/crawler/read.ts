/**
 * Opens a made-up page, for the crawler. It asks the services that make the pages (../web and ../feeds) directly,
 * and never makes a request. So it can't reach this computer, its other ports or any other address, and what it
 * reads is always the same as opening the page, including on an earlier day (../../asof.ts).
 */
import { isIP } from "node:net";
import { OUR_AGENT } from "@/lib/http/agent";
import { NAMED_US, Robots } from "@/lib/http/robots";
import { isThisComputer } from "../../guard";
import type { SampleRequest, SampleService } from "../../types";
import { services as videos } from "../dataforseo/videos";
import { services as feeds } from "../feeds";
import { services as web } from "../web";
import type { Fetched } from "./html";

/** Only made-up websites and YouTube pages. None of the other services are pages anyone could open. */
const READERS: SampleService[] = [...videos.filter((s) => s.name === "Sample video pages"), ...feeds.filter((s) => s.name === "YouTube pages and feeds" || s.name === "Site feeds"), ...web];
/** The crawler's own made-up address. It isn't a website, so it can't be opened as one. */
export const HOST = "crawler.example";
const MOST_REDIRECTS = 10;

/** Why the crawler may not open an address, in the real crawler's words, or null when it may. */
export function refused(raw: string): string | null {
  let url: URL;
  try { url = new URL(String(raw).trim()); } catch { return "not a URL"; }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (url.protocol !== "http:" && url.protocol !== "https:") return `${url.protocol.replace(":", "")} scheme`;
  if (url.username || url.password) return "credentials in the URL";
  // No made-up site has a bare IP address, so none is ever opened.
  if (isIP(host)) return `${host} is not a public address`;
  if (isThisComputer(host) || !host.includes(".") || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return `${host} is a local name`;
  return null;
}

export type ReadResult = { page: Fetched } | { error: string };

/** Opens a page and follows its redirects. Each address along the way is checked before it's opened. */
export async function open(address: string, o: { signal?: AbortSignal | null; agent?: string } = {}): Promise<ReadResult> {
  const started = Date.now();
  let url = address, status = 0;
  for (let hop = 0; hop <= MOST_REDIRECTS; hop += 1) {
    const why = refused(url);
    if (why) return { error: hop ? `refused: it redirected to an address that is not public (${why})` : `refused: ${why}` };
    o.signal?.throwIfAborted();
    const at = new URL(url), host = at.hostname.toLowerCase(), service = host === HOST ? undefined : READERS.find((s) => s.match(host, at));
    const req: SampleRequest = {
      url: at, method: "GET", headers: new Headers({ "user-agent": o.agent || OUR_AGENT }), signal: o.signal,
      text: async () => "", bytes: async () => new Uint8Array(), json: async <T,>() => ({}) as T, form: async () => null,
    };
    const res = service && (await service.handle(req));
    if (!res) return { error: "net::ERR_NAME_NOT_RESOLVED" };
    status ||= res.status;
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (next) {
      try { url = new URL(next, url).toString(); } catch { return { error: "net::ERR_INVALID_REDIRECT" }; }
      continue;
    }
    return { page: { url: address, final: at.toString(), status, finalStatus: res.status, headers: Object.fromEntries(res.headers), html: await res.text(), ms: Date.now() - started } };
  }
  return { error: "net::ERR_TOO_MANY_REDIRECTS" };
}

/** The rules of the site an address is on, by the app's own reading of a robots.txt, which is the real crawler's too. */
export async function rulesOf(url: string): Promise<Robots> {
  return new Robots((refused(url) ? null : await file(new URL("/robots.txt", url).toString())) ?? "");
}
/** Whether the site names our crawler and keeps it off this page. */
export const keptFromUs = async (url: string): Promise<boolean> => (await rulesOf(url)).refuses(url, { respect: false }) === "named";

/** `open`, for one page someone asked for: a site that names our crawler refuses it first. */
export const visit = async (url: string, o?: Parameters<typeof open>[1]): Promise<ReadResult> => (await keptFromUs(url)) ? { error: NAMED_US } : open(url, o);

/** A file's text, such as robots.txt, or null when it isn't there. */
export async function file(url: string): Promise<string | null> {
  const r = await open(url);
  return "page" in r && r.page.finalStatus === 200 ? r.page.html : null;
}

/** The content type when it isn't something to read as a page. */
export function notText(headers: Record<string, string>): string | null {
  const type = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  return type && !["text/html", "application/xhtml+xml", "text/plain"].includes(type) ? type : null;
}
