/**
 * URL discovery + page fetching for the llms.txt generator.
 *
 * Three sources, all producing the same PageMeta[]:
 *  - "sitemap" — one sitemap URL the user pasted
 *  - "gsc"     — every sitemap Search Console knows about for the property
 *  - "crawl"   — no sitemap at all: breadth-first from the homepage
 *
 * The crawl source prefers the optional crawl4ai sidecar (CRAWL_SERVICE_URL) because it
 * renders JS; the in-process BFS below is the fallback and only sees static HTML.
 *
 * Pages are read with lib/html (one pass over the tags, the same reader as the audit)
 * rather than a DOM library — we need title, description, visible-word count and hrefs
 * from up to 2 000 pages, and a DOM for that would dominate the runtime.
 *
 * Pages and sitemaps are read through lib/http/publicUrl, every redirect hop checked: a
 * sitemap's <loc>s and a page's redirects are the site's word and could name this machine or
 * the user's network. Only public addresses, plus `trustHost` — the user's own site on their
 * dev box, when they chose it (LlmsJobInput.trustTarget) — that host alone.
 *
 * robots.txt (lib/http/robots): a page whose site names our crawler is never read. The crawl source
 * also keeps what the site tells every crawler, in the sidecar and here alike; a sitemap's pages are
 * a list the user asked for.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { fetchSitemapUrls, getAccessToken, listSitemaps } from "@/lib/gsc/google";
import { countWords, firstMeta, firstWords, mainText, readPage, visibleText } from "@/lib/html/page";
import { attr, scanHtml } from "@/lib/html/scan";
import { privateHostOf } from "@/lib/http/publicUrl";
import { fetchSite, robotsOf } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import type { CrawledPage, LlmsJobInput, LlmsProgress, PageMeta } from "./types";
import { keptOutBy, OUR_AGENT } from "@/lib/http/agent";

const PAGE_TIMEOUT_MS = 12_000;
/** HTML past this is cut: title, description and the first 400 words come long before it. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
/** Pages fetched in parallel — also the BFS frontier width. */
const BATCH = 8;
const MAX_SITEMAP_URLS = 5000;
/** Search Console can list dozens of sitemaps; only the first 20 are worth reading. */
const MAX_SITEMAPS = 20;
/** How much of each page's main text llms-full.txt gets. crawler/extract.py EXCERPT_WORDS is the same. */
const EXCERPT_WORDS = 400;

const ASSET_RE = /\.(jpg|jpeg|png|gif|svg|webp|pdf|zip|css|js|ico|xml|woff2?)$/i;
/** Same list minus xml — sitemap URLs are xml, so it must not filter them out. */
const SITEMAP_ASSET_RE = /\.(jpg|jpeg|png|gif|svg|webp|pdf|zip|css|js|ico|woff2?)$/i;

/**
 * Fetch one page. Never throws — an unreachable page, or one that is (or redirects to) an
 * address that is not public, becomes a status-0 empty meta.
 */
async function fetchPage(url: string, trustHost?: string): Promise<CrawledPage> {
  const empty = (status: number): CrawledPage => ({
    url,
    status,
    title: "",
    description: "",
    excerpt: "",
    wordCount: 0,
    links: [],
  });

  try {
    const res = await fetchSite(url, { maxBytes: MAX_PAGE_BYTES, timeoutMs: PAGE_TIMEOUT_MS, truncate: true, maxRedirects: 6, userAgent: OUR_AGENT, trustHost });
    if (!res) return empty(0);

    const contentType = res.contentType ?? "";
    if (res.status < 200 || res.status >= 300 || !/text\/html/i.test(contentType)) return empty(res.status);

    const html = res.buf.toString("utf8");
    const page = readPage(html);
    const description = firstMeta(page.names, "description") || firstMeta(page.properties, "og:description");
    const text = visibleText(html);

    const links: string[] = [];
    for (const token of scanHtml(html)) {
      const href = token.type === "open" && token.name === "a" ? attr(token, "href") : null;
      if (!href || href.includes("#")) continue;
      try {
        links.push(new URL(href, url).href);
      } catch {
        // Not an address.
      }
    }

    return {
      // res.url reflects redirects — record where we actually landed.
      url: res.url || url,
      status: res.status,
      title: page.title,
      description: description.replace(/\s+/g, " "),
      excerpt: mainText(html, EXCERPT_WORDS),
      wordCount: countWords(text),
      links,
    };
  } catch {
    return empty(0);
  }
}

/** Fetch a known URL list in batches, dropping the link lists we don't need here. */
async function fetchAll(
  urls: string[],
  onProgress?: (done: number, total: number) => void,
  trustHost?: string,
): Promise<PageMeta[]> {
  const out: PageMeta[] = [];
  for (let i = 0; i < urls.length; i += BATCH) {
    const batch = urls.slice(i, i + BATCH);
    const pages = await Promise.all(batch.map((u) => fetchPage(u, trustHost)));
    out.push(...pages.map(({ links: _links, ...meta }) => meta));
    onProgress?.(out.length, urls.length);
  }
  return out;
}

const isSameHost = (url: string, domain: string): boolean => {
  try {
    return new URL(url).hostname.replace(/^www\./, "") === domain;
  } catch {
    return false;
  }
};

/** Dedupe key: ignore hash/query and a trailing slash so /a and /a/?x= collapse. */
const canonical = (url: string): string =>
  url
    .replace(/[#?].*$/, "")
    .replace(/\/$/, "")
    .toLowerCase();

/** Breadth-first crawl from the homepage, same host only. What robots.txt closes to crawlers is left out. */
async function crawlSite(
  domain: string,
  maxPages: number,
  onProgress?: (done: number, total: number) => void,
  trustHost?: string,
): Promise<PageMeta[]> {
  const mayRead = async (url: string): Promise<boolean> => !(await robotsOf(url, trustHost)).refuses(url);
  const home = `https://${domain}/`;
  const queue = (await mayRead(home)) ? [home] : [];
  const seen = new Set([canonical(home)]);
  const out: PageMeta[] = [];

  while (queue.length && out.length < maxPages) {
    const batch = queue.splice(0, BATCH);
    for (const page of await Promise.all(batch.map((u) => fetchPage(u, trustHost)))) {
      const { links, ...meta } = page;
      out.push(meta);
      if (out.length >= maxPages) break;
      for (const link of links) {
        // Cap the frontier at 3x the target so a huge site doesn't grow it unboundedly.
        if (out.length + queue.length >= 3 * maxPages) break;
        if (
          isSameHost(link, domain) &&
          /^https?:/.test(link) &&
          !seen.has(canonical(link)) &&
          !ASSET_RE.test(link) &&
          (await mayRead(link))
        ) {
          seen.add(canonical(link));
          queue.push(link);
        }
      }
    }
    onProgress?.(out.length, Math.min(maxPages, out.length + queue.length));
  }
  return out;
}

async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(
    /\/$/,
    "",
  );
}

/**
 * Hand the crawl to the crawl4ai sidecar when it's running. Returns null on any
 * problem (not configured, unhealthy, job failed, timed out) so the caller falls back
 * to the in-process crawl rather than surfacing an error.
 */
async function crawlViaService(
  domain: string,
  maxPages: number,
  onProgress?: (done: number, total: number) => void,
  trustHost?: string,
): Promise<PageMeta[] | null> {
  const base = await crawlServiceUrl();
  if (!base) return null;

  try {
    const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2500) });
    if (!health.ok) return null;

    // trustHost: the user's dev box, the one private host the sidecar may open (allow_host).
    // excerpt: each page's main text too, by the rule lib/html mainText follows. Only llms.txt asks;
    // a sidecar from before this ignores it and sends no text.
    const started = await fetch(`${base}/audit/crawl`, {
      method: "POST",
      headers: sidecarHeaders(base),
      body: JSON.stringify({ domain, seeds: [`https://${domain}/`], max_pages: maxPages, excerpt: true, ...(trustHost ? { allow_host: trustHost } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    const { job_id: jobId } = (await started.json()) as { job_id?: string };
    if (!jobId) return null;

    // 400 polls x 2s ≈ 13 minutes, matched to the route's 300s… the job usually
    // finishes long before either bound; the loop exists so we never poll forever.
    for (let i = 0; i < 400; i++) {
      const job = await fetch(`${base}/audit/crawl/${jobId}`, {
        headers: sidecarHeaders(base, {}),
        signal: AbortSignal.timeout(15_000),
      })
        .then((r) => r.json())
        .catch(() => null);
      if (!job) break;

      onProgress?.(job.done ?? 0, job.total ?? maxPages);
      if (job.status === "done") {
        return ((job.pages ?? []) as Record<string, unknown>[]).map((p) => ({
          url: String(p.url),
          status: Number(p.statusCode),
          title: String(p.title ?? ""),
          description: String(p.metaDescription ?? ""),
          // Plain text already: its entities were decoded when the sidecar read the page.
          excerpt: typeof p.excerpt === "string" ? firstWords(p.excerpt.replace(/\s+/g, " ").trim(), EXCERPT_WORDS) : "",
          wordCount: Number(p.wordCount ?? 0),
        }));
      }
      if (job.status === "error") break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Why nothing was read, when robots.txt is the reason: an llms.txt of no pages would only hide it.
 * `crawl`: whether the pages were found by following links, which keeps every crawler's rules too.
 */
async function requireLetIn(metas: PageMeta[], domain: string, crawl: boolean, trustHost?: string): Promise<void> {
  if (metas.some((m) => m.status > 0)) return;
  const home = `https://${domain}/`;
  const why = (await robotsOf(home, trustHost)).refuses(home, { respect: crawl });
  if (why === "named") throw new Error(`${keptOutBy(domain)}, so no page could be read. If the site is yours, take that rule out. RanknestAI sees the change within an hour.`);
  if (why) throw new Error(`The robots.txt of ${domain} closes the site to crawlers, so no page could be read. If the site is yours, use its sitemap instead of a crawl.`);
}

/** Everything discovery needs — the `useAi` half of a job is not its business. */
export type CollectInput = Omit<LlmsJobInput, "useAi">;

/**
 * Discover and fetch the pages for one llms.txt job.
 * `totalUrls` is the pre-cap discovery count, so the UI can say "read 120 of 4 300".
 */
export async function collectPages(
  input: CollectInput,
  onProgress?: LlmsProgress,
): Promise<{ metas: PageMeta[]; totalUrls: number }> {
  const { source, domain, siteUrl, maxPages } = input;
  // The user's own site may live on their dev box: that one host is read wherever it is, but
  // only for a site the user chose (trustTarget). Everything else must be on the public web.
  const trustHost = input.trustTarget ? await privateHostOf(domain) : undefined;

  if (source === "crawl") {
    onProgress?.("Crawling site", 0, maxPages);
    const metas =
      (await crawlViaService(domain, maxPages, (d, t) =>
        onProgress?.("Crawling (crawl4ai)", d, t), trustHost,
      )) ?? (await crawlSite(domain, maxPages, (d, t) => onProgress?.("Crawling site", d, t), trustHost));
    await requireLetIn(metas, domain, true, trustHost);
    return { metas, totalUrls: metas.length };
  }

  onProgress?.("Reading sitemaps", 0, 0);
  let urls: string[] = [];

  if (source === "sitemap") {
    if (input.sitemapUrl) {
      urls = await fetchSitemapUrls(input.sitemapUrl, { maxUrls: MAX_SITEMAP_URLS, trustHost });
    }
  } else {
    const token = siteUrl ? await getAccessToken().catch(() => null) : null;
    if (token && siteUrl) {
      for (const sitemap of (await listSitemaps(token, siteUrl).catch(() => [])).slice(
        0,
        MAX_SITEMAPS,
      )) {
        urls.push(
          ...(await fetchSitemapUrls(sitemap.path, { maxUrls: MAX_SITEMAP_URLS }).catch(() => [])),
        );
      }
    }
  }

  urls = [...new Set(urls.map((u) => u.trim()).filter(Boolean))].filter(
    (u) => !SITEMAP_ASSET_RE.test(u),
  );
  const totalUrls = urls.length;

  urls = urls.slice(0, maxPages);
  onProgress?.("Fetching pages", 0, urls.length);
  const metas = await fetchAll(urls, (d, t) => onProgress?.("Fetching pages", d, t), trustHost);
  await requireLetIn(metas, domain, false, trustHost);
  return { metas, totalUrls };
}
