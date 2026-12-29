/**
 * Fetch one page and reduce it to clean markdown.
 *
 * Prefers the bundled crawler sidecar (CRAWL_SERVICE_URL → POST /extract) because it
 * runs a real browser and therefore sees client-rendered content. The response is
 * only trusted when it actually carries text (>40 chars) — the sidecar answers 200
 * with an empty body for pages it failed to render, and silently indexing those
 * would poison the KB. Anything else falls back to a plain fetch + regex
 * HTML→markdown pass, which is good enough for the static pages that make up most
 * of a site.
 *
 * `contentHash` is sha256 of the whitespace-normalised markdown: it is the sync
 * loop's "did this page actually change?" signal, so it must ignore reflow-only
 * edits.
 *
 * Whose address it is: AI chat's fetch_url hands over a URL the model chose, and the KB
 * sync, Flow research and carousels hand over URLs a sitemap, a search result or a page
 * named. None of them may aim the server at this machine (the app's own API answers GETs
 * on loopback) or the user's network, so only public addresses are read
 * (lib/http/publicUrl): the direct fetch checks every hop at connect time, follows
 * redirects by hand and stops at a size and a time cap; the sidecar, which connects by
 * itself, is only handed an address whose name resolves to public addresses, and its
 * answer is dropped when it ended up somewhere that is not. The sidecar holds the same
 * rule itself (crawler/netguard.py checks every connection its browser makes, redirect
 * hops included) and answers "refused: …" for an address it will not open, which is then
 * not read here either. An older sidecar, or one pinned elsewhere, may lack that: its
 * browser would follow a redirect (or a name that answers differently the second time)
 * before its answer comes back. Hence `directFirst` for the address a model chose:
 * fetch_url reads directly, and asks the sidecar only for a page that needs a browser,
 * handing it where the direct read landed. `allowPrivate` is for a caller that knows the
 * address is the user's own property on their own machine, and lets only that host
 * through (the sidecar is told so too, as allow_host): where it redirects is checked as
 * usual.
 * A site whose robots.txt names our crawler is read by neither: the sidecar refuses it, and the
 * direct fetch asks lib/http/robots first.
 * Stop reaches both fetches: the caller's signal and the run's ambient one
 * (lib/ai/agent/signal).
 *
 * The sidecar (crawl4ai, crawler/app.py) hands back the page's MAIN content: navigation, footers,
 * sidebars and cookie banners are dropped before its Markdown is made, and its pruning filter
 * keeps the article. An answer that is crawl4ai's own error text, or whose main content is a sliver
 * of the words on the page (the exclusions took the article), is not kept: the page is read
 * directly instead. Only HTML and plain text are pages; a PDF or an image is not read as one. Every
 * page says who read it (`renderer`), so research can say honestly whether twenty pages were
 * rendered or fetched plainly. `fetchPages` reads many at once through the sidecar's /extract_many
 * (the same address checks per page; a URL listed twice is read once), and plain direct reads when
 * the sidecar is not running; `sidecarAvailable` says which it will be.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { anySignal, signalWith } from "@/lib/ai/agent/signal";
import { envValue } from "@/lib/env-file";
import { firstBlock, replaceBlocks, replaceElements, replaceTags } from "@/lib/html/cut";
import { readPage } from "@/lib/html/page";
import { OUR_AGENT } from "@/lib/http/agent";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import { fetchSite } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import type { FetchedPage } from "./types";

const CRAWLER_TIMEOUT_MS = 30_000;
/** The direct fetch, redirects and body included. */
const DIRECT_TIMEOUT_MS = 15_000;
/** HTML past this is cut: the text a chunker or the model needs is long before it. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
/** http → https → www → a trailing slash is three already; the old follow-everything took 20. */
const MAX_PAGE_REDIRECTS = 6;

/** Response shape of the crawler sidecar's /extract endpoint. */
interface ExtractResponse {
  ok?: boolean;
  url?: string;
  statusCode?: number;
  title?: string;
  markdown?: string;
  etag?: string | null;
  lastModified?: string | null;
  wordCount?: number;
  /** Words of the whole page as a reader sees it (absent: an older sidecar). */
  pageWordCount?: number;
  hasNoindex?: boolean;
  /** "crawl4ai" when its browser read the page, "http" for its plain-HTTP fallback (absent: an older sidecar). */
  renderer?: string;
  /** Why the page could not be read, when ok is false: "refused: …" for an address it will not open. */
  error?: string | null;
}

/** The sidecar would not open the address: it is not public, the page led somewhere that is not, or robots.txt names our crawler. */
const REFUSED = "refused" as const;
type SidecarAnswer = FetchedPage | null | typeof REFUSED;

const refusedBySidecar = (data: ExtractResponse): boolean => /^refused\b/i.test(String(data.error ?? ""));

async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(/\/$/, "");
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Strip tags, decode the handful of entities that actually show up, tidy blank lines. */
function stripTags(html: string): string {
  return replaceTags(html, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * HTML→markdown by simple rules. Crude on purpose — headings and list items are all the chunker needs.
 * The title and noindex are facts, not text: lib/html/page reads those. The text comes out exactly as
 * the regexes it once used gave it, so no page looks changed (lib/html/cut), but a page that never
 * closes its tags can't hold up the app. Exported for its tests.
 * <header> and <form> are kept, as in the sidecar: an article's H1 often sits in a <header>, and
 * ASP.NET wraps the whole page in one <form id="aspnetForm">.
 */
export function htmlToMarkdown(html: string): { title: string; markdown: string; noindex: boolean } {
  const { title, names } = readPage(html);
  // Any robots tag that says so: with several, search engines follow the strictest.
  const noindex = (names.get("robots") ?? []).some((content) => /noindex/i.test(content));
  let stripped = html;
  for (const name of ["script", "style"]) stripped = replaceBlocks(stripped, [name], " ", { wordEnd: false });
  stripped = replaceBlocks(stripped, ["nav", "footer", "aside", "noscript"], " ");
  // prefer <main>/<article> when present so chrome doesn't get indexed
  let body = firstBlock(stripped, ["main", "article"]) ?? stripped;
  for (const level of [1, 2, 3, 4]) body = replaceElements(body, `h${level}`, (inner) => `\n\n${"#".repeat(level)} ${stripTags(inner)}\n`);
  body = replaceElements(body, "li", (inner) => `\n- ${stripTags(inner)}`).replace(/<\/(p|div|section|article|tr|h[1-6])>/gi, "\n\n");
  return { title, markdown: stripTags(body), noindex };
}

export interface FetchPageOptions {
  /** Ends both fetches early (the run's Stop is added on its own). */
  signal?: AbortSignal;
  /**
   * Read this URL's host even when it is local or private: only for the user's own property on
   * their own machine (kit offLimitsHost). That host alone — a redirect elsewhere is checked like
   * any address — and the caps hold. AI chat's run refuses a local address before fetch_url runs
   * (lib/ai/agent/urlGuard), so in a chat this never comes into play.
   */
  allowPrivate?: boolean;
  /**
   * Read the page directly first and hand the sidecar only a page that needs a browser: a 2xx
   * with next to no text (rendered client-side) or a bot wall's status. For an address the model
   * chose (fetch_url). The sidecar connects and follows redirects by itself, where nothing here
   * can check them; the direct read checks each hop as it connects. So an address that is, or
   * redirects to, somewhere private is refused before the sidecar hears of it, and the sidecar is
   * handed only the address the direct read landed on.
   */
  directFirst?: boolean;
  /**
   * With `directFirst`: once the direct read has checked where the page lands, take its text from
   * the sidecar whenever the sidecar answers, not only for a page that needs a browser — the
   * sidecar's main-content Markdown is cleaner than the plain read's. The direct text stands when
   * the sidecar is down, says nothing, or lands somewhere else that is not public; a page that
   * answered with an error status (a 404) is not handed on.
   */
  rendered?: boolean;
}

/** http(s) with no credentials in it, any host. */
function anyHttpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/** Statuses a bot wall answers a plain fetch with, where a real browser often gets the page. */
const WALL_STATUSES = new Set([401, 403, 429, 503]);
/** A 2xx page with fewer words than this was most likely rendered in the browser. */
const THIN_WORDS = 50;

const needsBrowser = (page: FetchedPage): boolean =>
  (page.ok && page.wordCount < THIN_WORDS) || WALL_STATUSES.has(page.statusCode);

/**
 * A sidecar page with more words than this on it, whose main content came out under THIN_SHARE of
 * them, lost its article to the exclusions (crawler/app.py retries such a page itself; an older
 * sidecar does not): it is read directly instead.
 */
const THIN_PAGE_WORDS = 200;
const THIN_SHARE = 0.15;
/** What a page may be. A PDF, an image or a download is not read as text. */
const TEXT_TYPES = new Set(["text/html", "application/xhtml+xml", "text/plain"]);

/**
 * One sidecar answer as a page; null when it is not one to keep: not ok, next to no text, crawl4ai's
 * own error text, thin, or it landed somewhere `allowed` refuses; REFUSED when the sidecar would not
 * open the address at all. The sidecar follows redirects in its own browser: where it landed is
 * checked like the address it was given, and a page from somewhere private is not read out.
 */
async function sidecarPage(data: ExtractResponse, asked: string, allowed: (raw: string) => Promise<boolean>): Promise<SidecarAnswer> {
  if (refusedBySidecar(data)) return REFUSED;
  const landed = data.url || asked;
  const markdown = data.markdown ?? "";
  if (!data.ok || markdown.trim().length <= 40 || /^\s*Crawl4AI Error:/.test(markdown) || !(await allowed(landed))) return null;
  const words = data.wordCount ?? markdown.split(/\s+/).filter(Boolean).length;
  const pageWords = data.pageWordCount ?? 0;
  if (pageWords > THIN_PAGE_WORDS && words < THIN_SHARE * pageWords) return null;
  return {
    ok: true,
    statusCode: data.statusCode ?? 200,
    finalUrl: landed,
    title: data.title ?? "",
    markdown,
    etag: data.etag ?? null,
    lastModified: data.lastModified ?? null,
    contentHash: sha256(normalize(markdown)),
    wordCount: words,
    noindex: !!data.hasNoindex,
    // Its plain-HTTP fallback saw what a direct read sees; an older sidecar says nothing and used its browser.
    renderer: data.renderer === "http" ? "direct" : "crawl4ai",
  };
}

/**
 * The sidecar's reading of `url`: null when it is down, slow, answered with no text, or landed
 * somewhere `allowed` refuses; REFUSED when it would not open the address. Only handed an address
 * `allowed` passed, or one the direct read has just connected to (which checked it the same way).
 * `own`: the user's own dev-box host (allowPrivate), the one private host the sidecar may open.
 */
async function readViaSidecar(
  service: string,
  url: string,
  allowed: (raw: string) => Promise<boolean>,
  signal: AbortSignal | undefined,
  own?: string,
): Promise<SidecarAnswer> {
  try {
    const res = await fetch(`${service}/extract`, {
      method: "POST",
      headers: sidecarHeaders(service),
      body: JSON.stringify(own ? { url, allow_host: own } : { url }),
      signal: anySignal(AbortSignal.timeout(CRAWLER_TIMEOUT_MS), signal),
    });
    if (!res.ok) return null;
    return await sidecarPage((await res.json()) as ExtractResponse, url, allowed);
  } catch {
    // sidecar down or slow
    return null;
  }
}

/** The page read here, every hop checked as it connects. Null when refused (its site's robots.txt too), unreachable, or not a page. */
async function readDirect(url: string, own: string | undefined, signal: AbortSignal | undefined): Promise<FetchedPage | null> {
  if (signal?.aborted) return null;
  const res = await fetchSite(url, {
    maxBytes: MAX_PAGE_BYTES,
    timeoutMs: DIRECT_TIMEOUT_MS,
    signal,
    truncate: true,
    maxRedirects: MAX_PAGE_REDIRECTS,
    trustHost: own,
    userAgent: OUR_AGENT,
    accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
  });
  if (!res) return null;
  // No content type at all is read as HTML, as a browser would.
  const type = (res.contentType ?? "").split(";")[0].trim().toLowerCase();
  if (type && !TEXT_TYPES.has(type)) return null;
  const header = (name: string): string | null => {
    const v = res.headers[name];
    return typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? null) : null;
  };
  const text = res.buf.toString("utf8");
  const { title, markdown, noindex } = type === "text/plain" ? { title: "", markdown: text.trim(), noindex: false } : htmlToMarkdown(text);
  return {
    ok: res.status >= 200 && res.status < 300,
    statusCode: res.status,
    finalUrl: res.url,
    title,
    markdown,
    etag: header("etag"),
    lastModified: header("last-modified"),
    contentHash: sha256(normalize(markdown)),
    wordCount: markdown.split(/\s+/).filter(Boolean).length,
    noindex,
    renderer: "direct",
  };
}

/**
 * Fetch + extract a page. Null when even the direct fetch failed, and when the address (or one it
 * redirects to) is not on the public web.
 */
export async function fetchPage(url: string, opts: FetchPageOptions = {}): Promise<FetchedPage | null> {
  const signal = signalWith(opts.signal);
  const own = opts.allowPrivate ? anyHttpUrl(url)?.host.toLowerCase() : undefined;
  const allowed = async (raw: string): Promise<boolean> => {
    const u = anyHttpUrl(raw);
    if (!u) return false;
    return (!!own && u.host.toLowerCase() === own) || !!(await checkPublicUrl(u));
  };
  if (signal?.aborted || !(await allowed(url))) return null;

  const service = await crawlServiceUrl();
  if (opts.directFirst) {
    const direct = await readDirect(url, own, signal);
    // Refused (not public, a hop that is not, too many redirects) or unreachable: the sidecar is
    // not asked either, as it would follow the same redirects with nothing to stop it.
    if (!direct || !service || signal?.aborted) return direct;
    const ask = opts.rendered ? direct.ok || WALL_STATUSES.has(direct.statusCode) : needsBrowser(direct);
    if (!ask) return direct;
    const rendered = await readViaSidecar(service, direct.finalUrl, allowed, signal, own);
    // The sidecar judged that address not public (a name that now answers privately): nothing of it is kept.
    if (rendered === REFUSED) return null;
    return rendered ?? direct;
  }

  if (service) {
    const rendered = await readViaSidecar(service, url, allowed, signal, own);
    // Refused: not read directly either, as the direct read would only be told the same.
    if (rendered === REFUSED) return null;
    if (rendered) return rendered;
  }
  return readDirect(url, own, signal);
}

/* ───────────────────────────── many pages at once ───────────────────────────── */

/** URLs per /extract_many request (the sidecar refuses more). */
const MANY_MAX = 25;
/** Pages the sidecar renders at once (crawler/app.py RENDER_SLOTS), for the batch's time allowance. */
const SIDECAR_SLOTS = 5;
/** Worst case for one page in the sidecar: its browser budget, then its plain-HTTP fallback. */
const SIDECAR_PAGE_MS = 65_000;
/** How long a "the sidecar is up" answer is trusted, and how long /health may take. */
const HEALTH_TTL_MS = 15_000;
const HEALTH_TIMEOUT_MS = 2_000;

let health: { service: string; up: boolean; at: number } | null = null;

/**
 * Is the crawl4ai sidecar configured and answering right now? For honest status lines ("Reading 20
 * top pages with crawl4ai" or "crawl4ai isn't running") and for fetchPages' choice of reader. The
 * answer is kept for a few seconds per sidecar address.
 */
export async function sidecarAvailable(): Promise<boolean> {
  const service = await crawlServiceUrl();
  if (!service) return false;
  if (health && health.service === service && Date.now() - health.at < HEALTH_TTL_MS) return health.up;
  let up = false;
  try {
    const res = await fetch(`${service}/health`, { signal: signalWith(AbortSignal.timeout(HEALTH_TIMEOUT_MS)) });
    up = res.ok && !!((await res.json().catch(() => null)) as { ok?: boolean } | null)?.ok;
  } catch {
    up = false;
  }
  health = { service, up, at: Date.now() };
  return up;
}

export interface FetchPagesOptions {
  /** Ends every read early (the run's Stop is added on its own). */
  signal?: AbortSignal;
  /** Direct reads in flight at once, when the sidecar is down or a page falls back. Default 5. */
  concurrency?: number;
  /** Called as each URL settles (read, fallen back, or given up on): how many are done, of how many. */
  onProgress?: (done: number, total: number) => void;
}

/** Run `worker` over `items` with at most `limit` in flight. */
async function inPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) await worker(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
}

/**
 * Up to 25 pages through /extract_many, streamed: `take(i, page)` as each one finishes, with null for
 * one the sidecar could not read (or that landed somewhere not public), REFUSED for one it would not
 * open. False when the endpoint is not there at all (an older sidecar), so the caller reads those
 * pages through /extract instead. Pages the stream never got to (the batch timed out, Stop) are
 * simply not taken.
 */
async function readManyViaSidecar(
  service: string,
  urls: string[],
  allowed: (raw: string) => Promise<boolean>,
  signal: AbortSignal | undefined,
  take: (index: number, page: SidecarAnswer) => Promise<void>,
): Promise<boolean> {
  const budget = 30_000 + Math.ceil(urls.length / SIDECAR_SLOTS) * SIDECAR_PAGE_MS;
  let res: Response;
  try {
    res = await fetch(`${service}/extract_many`, {
      method: "POST",
      headers: sidecarHeaders(service),
      body: JSON.stringify({ urls, stream: true }),
      signal: anySignal(AbortSignal.timeout(budget), signal),
    });
  } catch {
    return true;
  }
  if (res.status === 404 || res.status === 405) return false;
  if (!res.ok || !res.body) return true;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const line = async (text: string) => {
    if (!text.trim()) return;
    let item: (ExtractResponse & { index?: number }) | null = null;
    try {
      item = JSON.parse(text) as ExtractResponse & { index?: number };
    } catch {
      return;
    }
    const i = Number(item?.index);
    if (!Number.isInteger(i) || i < 0 || i >= urls.length) return;
    await take(i, await sidecarPage(item, urls[i], allowed).catch(() => null));
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        await line(buffered.slice(0, nl));
        buffered = buffered.slice(nl + 1);
      }
    }
    await line(buffered + decoder.decode());
  } catch {
    // timed out or stopped mid-stream: what came through is kept
  } finally {
    reader.cancel().catch(() => undefined);
  }
  return true;
}

/**
 * Read many public pages, results in input order (null where a page could not be read or its
 * address is not on the public web). With the sidecar up they go through /extract_many — crawl4ai
 * renders them a few at a time on one browser — and each landed URL is checked with the same rule
 * as a single read; a page it could not read, or that landed somewhere not public, is then read directly
 * here, and one it refused is not. With the sidecar down every page is read directly, `concurrency` at a time. Only public
 * addresses: no allowPrivate here. A URL listed twice is read once, and every copy gets that page.
 */
export async function fetchPages(urls: string[], opts: FetchPagesOptions = {}): Promise<(FetchedPage | null)[]> {
  const signal = signalWith(opts.signal);
  const out: (FetchedPage | null)[] = urls.map(() => null);
  const total = urls.length;
  // Each URL's first index, and the later indices that repeat it.
  const firstAt = new Map<string, number>();
  const repeats = new Map<number, number[]>();
  urls.forEach((u, i) => {
    const first = firstAt.get(u);
    if (first === undefined) firstAt.set(u, i);
    else repeats.set(first, [...(repeats.get(first) ?? []), i]);
  });
  const firsts = [...firstAt.values()];
  let settled = 0;
  const settle = (i: number, page: FetchedPage | null) => {
    const same = repeats.get(i) ?? [];
    out[i] = page;
    for (const k of same) out[k] = page;
    settled += 1 + same.length;
    try {
      opts.onProgress?.(settled, total);
    } catch {
      // progress is a courtesy
    }
  };
  const allowed = async (raw: string): Promise<boolean> => !!anyHttpUrl(raw) && !!(await checkPublicUrl(raw));
  const permitted = await Promise.all(firsts.map((i) => (signal?.aborted ? false : allowed(urls[i]).catch(() => false))));
  const todo: number[] = [];
  permitted.forEach((ok, n) => (ok ? todo.push(firsts[n]) : settle(firsts[n], null)));
  if (!todo.length || signal?.aborted) return out;

  const service = await crawlServiceUrl();
  const fallback: number[] = [];
  let viaExtract = false;
  if (service && (await sidecarAvailable())) {
    for (let start = 0; start < todo.length && !signal?.aborted; start += MANY_MAX) {
      const chunk = todo.slice(start, start + MANY_MAX);
      const taken = new Set<number>();
      const supported = await readManyViaSidecar(
        service,
        chunk.map((i) => urls[i]),
        allowed,
        signal,
        async (k, page) => {
          taken.add(k);
          // Refused: not public as the sidecar sees it, or kept from us by robots.txt, so not read directly either.
          if (page === REFUSED) settle(chunk[k], null);
          else if (page) settle(chunk[k], page);
          else fallback.push(chunk[k]);
        },
      );
      if (!supported) viaExtract = true;
      chunk.forEach((i, k) => taken.has(k) || fallback.push(i));
    }
  } else {
    fallback.push(...todo);
  }

  await inPool(fallback, opts.concurrency ?? 5, async (i) => {
    if (signal?.aborted) return settle(i, null);
    // An older sidecar without /extract_many still reads one page at a time; otherwise the sidecar
    // already had its go, and the page is read here, every hop checked.
    const page = viaExtract ? await fetchPage(urls[i], { signal }).catch(() => null) : await readDirect(urls[i], undefined, signal).catch(() => null);
    settle(i, page);
  });
  return out;
}
