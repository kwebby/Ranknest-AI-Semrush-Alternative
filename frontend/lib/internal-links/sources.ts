/**
 * Where the URL universe for an internal-link run comes from. Three sources, chosen
 * by the user in the UI:
 *
 *   gsc     — pages Search Console reports as INDEXED (the default: the only pages
 *             that can actually pass link equity)
 *   kb      — every page already crawled into the Knowledge Base (works offline, and
 *             carries titles, but only covers what the KB sync fetched)
 *   sitemap — the site's own sitemap.xml, for properties not connected to GSC
 *
 * The kb and sitemap sources have no indexation signal, so they mark everything
 * indexed:true — otherwise every page would be reported as an orphan.
 *
 * A sitemap index names its children itself, so each sitemap is read only from a public address,
 * every redirect hop checked (lib/http/publicUrl), and a child or <loc> on this machine or a
 * private network is dropped before it is queued.
 *
 * Server-only.
 */

import { getIndexation } from "@/lib/gsc/indexation-service";
import { publicHttpUrl } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut } from "@/lib/http/robots";
import { listKbPages } from "@/lib/kb/store";
import { normalizeUrl } from "./crawl";
import type { IlSource } from "./types";
import { keptOutBy, OUR_AGENT } from "@/lib/http/agent";

/** A seed URL from Search Console / the Knowledge Base / the sitemap, pre-crawl. */
export interface IlSourceUrl {
  url: string;
  indexed: boolean;
  coverageState?: string;
  title?: string;
  topQuery?: string;
}

const MAX_SITEMAP_URLS = 5_000;
/** Stop chasing <sitemapindex> children after this many files — some sites nest forever. */
const MAX_SITEMAP_FILES = 60;
const SITEMAP_TIMEOUT_MS = 15_000;
/** A sitemap body past this is cut there: only whole <loc>s are read from it. */
const SITEMAP_MAX_BYTES = 8 * 1024 * 1024;
const MAX_KB_PAGES = 5_000;

export async function loadSourceUrls(source: IlSource, property: string): Promise<IlSourceUrl[]> {
  return source === "kb" ? fromKnowledgeBase(property) : source === "sitemap" ? fromSitemap(property) : fromSearchConsole(property);
}

async function fromSearchConsole(property: string): Promise<IlSourceUrl[]> {
  const report = await getIndexation(property);
  return report.pages
    .filter((page) => page.status === "indexed")
    .map((page) => ({ url: normalizeUrl(page.url), indexed: true, coverageState: page.coverageState }));
}

async function fromKnowledgeBase(property: string): Promise<IlSourceUrl[]> {
  const pages = await listKbPages(property, MAX_KB_PAGES).catch(() => []);
  return pages.map((page) => ({ url: normalizeUrl(page.url), indexed: true, title: page.title || undefined }));
}

async function fromSitemap(property: string): Promise<IlSourceUrl[]> {
  // Properties are either "https://site.com/" or "sc-domain:site.com".
  const base = property.startsWith("http") ? property : `https://${property.replace(/^sc-domain:/, "")}`;
  let origin = "";
  try {
    origin = new URL(base).origin;
  } catch {
    return [];
  }

  const queue = [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`];
  if (await keepsUsOut(queue[0])) throw new Error(`${keptOutBy(new URL(origin).hostname)}, so its sitemap can't be read.`);
  const fetched = new Set<string>();
  const urls = new Set<string>();

  while (queue.length && urls.size < MAX_SITEMAP_URLS && fetched.size < MAX_SITEMAP_FILES) {
    const sitemapUrl = queue.shift();
    if (!sitemapUrl) break;
    if (fetched.has(sitemapUrl)) continue;
    fetched.add(sitemapUrl);

    const res = await fetchSite(sitemapUrl, { maxBytes: SITEMAP_MAX_BYTES, timeoutMs: SITEMAP_TIMEOUT_MS, truncate: true, userAgent: OUR_AGENT });
    const xml = res && res.status >= 200 && res.status < 300 ? res.buf.toString("utf8") : "";
    if (!xml) continue;

    // In an index file a <loc> pointing at another .xml is a child sitemap, not a page.
    const isIndex = /<sitemapindex/i.test(xml);
    for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
      const loc = match[1];
      if (!publicHttpUrl(loc)) continue;
      if (isIndex && /\.xml(\.gz)?(\?|$)/i.test(loc)) queue.push(loc);
      else urls.add(normalizeUrl(loc));
    }
  }

  return [...urls].map((url) => ({ url, indexed: true }));
}
