/**
 * The crawler behind the internal-link map: fetches each page, pulls out every
 * SAME-HOST <a> (with its anchor text and rel=nofollow flag) and the readable body
 * text that the suggestion engine mines for topics.
 *
 * URL normalisation is the load-bearing part: Search Console, sitemaps and the HTML
 * itself all spell the same page differently (trailing slash, utm_*, #anchor), and if
 * those don't collapse to one string every page looks like an orphan.
 *
 * When the crawl4ai sidecar is configured, answering and new enough ("crawl-html" in its /health),
 * it renders each page and hands back the document (POST /crawl with html: true), so links a
 * script puts in a menu are found; this file then parses that document exactly as it parses a
 * direct fetch, so a page reads the same whichever reader fetched it. Its answer stands, an empty
 * one included — no page is fetched twice. Only when it is down, older, or fails on a page is the
 * page fetched directly: never one it refused. A failed fetch is NOT an error — the page stays in the map with no links.
 *
 * (It used to ask /extract for html, which /extract never sends: every page cost a browser
 * render and then a direct fetch, and script-made links were never seen.)
 *
 * The URLs come from Search Console, a sitemap or the knowledge base, so only public addresses are
 * read (lib/http/publicUrl): the direct fetch checks every redirect hop as it connects, and the
 * sidecar, which connects by itself, is only handed an address whose name resolves to public ones.
 * A page whose site names our crawler in its robots.txt is read by neither (lib/http/robots).
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { firstBlock, firstElement, replaceBlocks, replaceTags } from "@/lib/html/cut";
import { attr, scanHtml } from "@/lib/html/scan";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut, namedUs } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import type { IlLinkPosition } from "./build";
import { OUR_AGENT } from "@/lib/http/agent";

/** An <a> found while crawling, before boilerplate classification. */
export interface IlRawLink {
  source: string;
  target: string;
  anchor: string;
  nofollow: boolean;
  /** The landmark (<header>/<nav>/<aside>/<footer>) it sat in; "content" outside all of them. */
  position: IlLinkPosition;
}

export interface IlCrawledPage {
  url: string;
  title: string;
  links: IlRawLink[];
  content: string;
  /** False when the fetch failed — the page still enters the map, just with no links. */
  ok: boolean;
  /** Final HTTP status after redirects; 0 when nothing answered (or the address is not public). */
  status: number;
  /** The site's robots.txt names this app and keeps it off this page: nothing was asked, so `status` says nothing. */
  keptOut?: boolean;
  /** The normalised address it redirected to, when that differs from the page. */
  redirectTo?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CONCURRENCY = 6;
/** HTML past this is cut: the links and text the map needs come long before it. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/** Tracking/session params that create duplicate URLs for the same page. */
const JUNK_PARAM_RE = /^(utm_|gclid|fbclid|mc_|ref|source)/i;

const decodeEntities = (text: string): string =>
  text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');

/**
 * One canonical spelling per page: no hash, no credentials, no tracking params and
 * no trailing slash — except the bare origin, which keeps its "/" so it stays a valid URL.
 */
export function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
      if (JUNK_PARAM_RE.test(key)) url.searchParams.delete(key);
    }
    const withoutSlash = url.toString().replace(/\/(\?|$)/, (_match, tail: string) => (url.pathname === "/" ? "/" + tail : tail));
    return withoutSlash.replace(/\/$/, "");
  } catch {
    return raw;
  }
}

async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(/\/$/, "");
}

/** One page in the sidecar at worst: its browser budget, then its plain-HTTP fallback (as lib/kb/fetch). */
const SIDECAR_PAGE_MS = 65_000;
const HEALTH_TIMEOUT_MS = 2_500;
/** What a sidecar's /health lists when its /crawl hands back the rendered document (crawler/app.py FEATURES). */
const RENDERS_HTML = "crawl-html";

/**
 * The crawl service to render pages with: configured, answering, and new enough to hand back the
 * document. Asked once per crawl. An older sidecar would ignore `html: true` and answer without the
 * document, which would cost a render AND a direct fetch per page — so it is not asked at all.
 */
export async function renderingSidecar(): Promise<string | null> {
  const service = await crawlServiceUrl();
  if (!service) return null;
  try {
    const res = await fetch(`${service}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const json = res.ok ? ((await res.json().catch(() => null)) as { ok?: boolean; features?: unknown } | null) : null;
    return json?.ok === true && Array.isArray(json.features) && json.features.includes(RENDERS_HTML) ? service : null;
  } catch {
    return null;
  }
}

interface Fetched {
  /** "" on failure, a non-2xx answer, or an address that is not public. */
  html: string;
  status: number;
  finalUrl?: string;
  keptOut?: boolean;
}

/** The page's HTML — rendered by the sidecar when there is one, else a plain fetch — with the status the map shows. */
async function fetchHtml(url: string, timeoutMs: number, service: string | null): Promise<Fetched> {
  if (!(await checkPublicUrl(url))) return { html: "", status: 0 };
  if (service) {
    try {
      const res = await fetch(`${service}/crawl`, {
        method: "POST",
        headers: sidecarHeaders(service),
        body: JSON.stringify({ url, html: true }),
        signal: AbortSignal.timeout(SIDECAR_PAGE_MS),
      });
      if (res.ok) {
        const json = (await res.json()) as { html?: unknown; statusCode?: number; finalStatusCode?: number; finalUrl?: string; error?: string | null };
        if (/^refused\b/i.test(String(json.error ?? ""))) return { html: "", status: 0, keptOut: namedUs(json.error) };
        // Once it carries the document its answer stands, even an empty one (a dead page, a refused
        // address): reading the page again directly would fetch it twice.
        if (typeof json.html === "string") {
          const status = json.finalStatusCode ?? json.statusCode ?? 0;
          return { html: status >= 200 && status < 300 ? json.html.slice(0, MAX_PAGE_BYTES) : "", status, finalUrl: json.finalUrl || undefined };
        }
      }
    } catch {
      /* the sidecar failed on this page: read it directly */
    }
  }
  const res = await fetchSite(url, { maxBytes: MAX_PAGE_BYTES, timeoutMs, truncate: true, maxRedirects: 6, userAgent: OUR_AGENT });
  if (!res) return { html: "", status: 0, keptOut: await keepsUsOut(url) };
  return { html: res.status >= 200 && res.status < 300 ? res.buf.toString("utf8") : "", status: res.status, finalUrl: res.url };
}

/** The landmarks a link can sit in. */
const LANDMARKS = new Set<string>(["header", "nav", "footer", "aside"]);

/**
 * Same-host links only. Deduped on target+anchor, so a page that links to another
 * page twice with the same words counts once, but a second distinct anchor counts
 * (the first one's position is the one kept). Exported for its tests.
 *
 * Read tag by tag (lib/html/scan): a quote, an unquoted address or `data-href` can't change which
 * page a link points to, and an "<a href>" inside a script's string (a menu a script is about to
 * write) or a commented-out block is not a link on the page. A rendered document has the written
 * menu as real markup anyway.
 */
export function extractLinks(pageUrl: string, html: string): IlRawLink[] {
  let host: string;
  try {
    host = new URL(pageUrl).host;
  } catch {
    return [];
  }

  const links: IlRawLink[] = [];
  const seen = new Set<string>();
  const source = normalizeUrl(pageUrl);
  // The landmarks open around the current tag, innermost last. A stray closing tag is ignored; an
  // unclosed opener runs to the end of the page, as a browser would.
  const around: IlLinkPosition[] = [];
  let open: { target: string; nofollow: boolean; position: IlLinkPosition; text: string[] } | null = null;

  // At </a>, at the next <a> (links don't nest), or at the end of the page.
  const endLink = () => {
    if (!open) return;
    const { target, nofollow, position, text } = open;
    open = null;
    const anchor = text.join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
    const key = `${target}|${anchor}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ source, target, anchor: anchor || "(no anchor)", nofollow, position });
  };

  for (const token of scanHtml(html)) {
    if (token.type === "text") open?.text.push(html.slice(token.start, token.end));
    else if (token.type === "close") {
      if (token.name === "a") endLink();
      else if (LANDMARKS.has(token.name)) {
        const k = around.lastIndexOf(token.name as IlLinkPosition);
        if (k >= 0) around.length = k;
      }
    } else if (token.type === "open") {
      if (LANDMARKS.has(token.name)) around.push(token.name as IlLinkPosition);
      if (token.name !== "a") continue;
      endLink();

      const href = attr(token, "href");
      if (!href || href.includes("#") || /^\s*(mailto:|tel:|javascript:|data:)/i.test(href)) continue;
      let absolute: URL;
      try {
        absolute = new URL(href, pageUrl);
      } catch {
        continue;
      }
      if (absolute.host !== host) continue;
      const target = normalizeUrl(absolute.toString());
      if (target === source) continue;
      open = { target, nofollow: /nofollow/i.test(attr(token, "rel") ?? ""), position: around[around.length - 1] ?? "content", text: [] };
    }
  }
  endLink();
  return links;
}

/**
 * Title plus the readable body: chrome (nav/header/footer/aside/form) is dropped first. In one pass
 * (lib/html/cut), so a page that never closes its tags can't hold up the app. Exported for its tests.
 */
export function extractTitleAndText(html: string): { title: string; text: string } {
  const title = decodeEntities(firstElement(html, "title").replace(/\s+/g, " ").trim());
  let stripped = html;
  for (const name of ["script", "style"]) stripped = replaceBlocks(stripped, [name], " ", { wordEnd: false });
  stripped = replaceBlocks(stripped, ["nav", "header", "footer", "aside", "form", "noscript", "svg"], " ");
  const body = firstBlock(stripped, ["main", "article"]) ?? stripped;
  const text = decodeEntities(replaceTags(body, " "))
    .replace(/\s+/g, " ")
    .trim();
  return { title, text };
}

/** `service`: the rendering sidecar (renderingSidecar()); undefined asks for it, null reads directly. */
export async function crawlPage(url: string, timeoutMs = DEFAULT_TIMEOUT_MS, service?: string | null): Promise<IlCrawledPage> {
  const { html, status, finalUrl, keptOut } = await fetchHtml(url, timeoutMs, service === undefined ? await renderingSidecar() : service);
  const normalized = normalizeUrl(url);
  const landed = finalUrl ? normalizeUrl(finalUrl) : normalized;
  const redirectTo = landed !== normalized ? landed : undefined;
  if (!html) return { url: normalized, title: "", links: [], content: "", ok: false, status, redirectTo, ...(keptOut ? { keptOut } : {}) };
  const links = extractLinks(url, html);
  const { title, text } = extractTitleAndText(html);
  return { url: normalized, title, links, content: text, ok: true, status, redirectTo };
}

/**
 * Crawl every URL with a fixed pool of workers pulling off a shared cursor, keyed by
 * the NORMALISED url so lookups from the seed list line up.
 */
export async function crawlPages(
  urls: string[],
  concurrency = DEFAULT_CONCURRENCY,
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, IlCrawledPage>> {
  const out = new Map<string, IlCrawledPage>();
  let cursor = 0;
  let done = 0;
  const service = urls.length ? await renderingSidecar() : null;

  async function worker(): Promise<void> {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      const page = await crawlPage(url, DEFAULT_TIMEOUT_MS, service);
      out.set(page.url, page);
      onProgress?.(++done, urls.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  return out;
}
