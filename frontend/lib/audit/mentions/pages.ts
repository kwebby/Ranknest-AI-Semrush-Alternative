/**
 * The lists the page-level scopes work from, worked out from the crawl and Search Console. Pure.
 *
 *  - Sections: the site's top-level folders, biggest first, with how many crawled pages each holds.
 *  - Indexed pages: the pages the audit knows are indexed. Search Console only reports impressions for a
 *    page Google has indexed, so with a property connected those are the pages with impressions (the
 *    same join that fills the Coverage tab). With none connected, the crawl's indexable pages that
 *    answered 200 stand in, and the report says which list was used.
 */

import { normalizeSectionPath } from "../config";
import { isOwnUrl, urlKey } from "./parse";

export interface SectionSuggestion {
  path: string;
  pages: number;
}

/** The first folder of an address: "/blog/" for /blog/post-1. Pages at the top level have none. */
export function topFolder(url: string): string {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return "";
  }
  const first = path.split("/").filter(Boolean);
  // "/pricing" is a page, not a folder; "/blog/x" puts x in /blog/.
  if (first.length < 2) return "";
  // Kept as the address writes it (percent-encoded), so the folder can be sent back as a URL.
  return normalizeSectionPath(`/${first[0]}/`);
}

/** Top-level folders of the site's crawled pages, biggest first (ties by name). Folders of one page are left out. */
export function suggestSections(urls: readonly string[], domain: string, max = 20): SectionSuggestion[] {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const url of urls) {
    if (!isOwnUrl(url, domain)) continue;
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const folder = topFolder(url);
    if (folder) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, pages]) => pages >= 2)
    .map(([path, pages]) => ({ path, pages }))
    .sort((a, b) => b.pages - a.pages || a.path.localeCompare(b.path))
    .slice(0, max);
}

/**
 * The origin the audit actually crawled the site on ("https://www.example.com"): the scheme and host
 * most of the site's own crawled pages have (the bare domain or its www., never another subdomain; https
 * first on a tie). Folder targets are built on it, never on the bare domain, because DataForSEO doesn't
 * document whether a URL target with or without www, or on http, matches the other: a site served only
 * on www would otherwise match nothing. `https://<domain>` when the crawl has none of its pages.
 */
export function crawlOrigin(urls: readonly string[], domain: string): string {
  const d = domain.trim().toLowerCase().replace(/^www\./, "");
  const counts = new Map<string, number>();
  for (const url of urls) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      continue;
    }
    const host = u.hostname.toLowerCase();
    if ((u.protocol !== "https:" && u.protocol !== "http:") || (host !== d && host !== `www.${d}`)) continue;
    counts.set(u.origin, (counts.get(u.origin) ?? 0) + 1);
  }
  let best: string | null = null;
  let most = 0;
  for (const [origin, n] of counts) {
    if (n > most || (n === most && best !== null && origin.startsWith("https:") && !best.startsWith("https:"))) {
      best = origin;
      most = n;
    }
  }
  return best ?? `https://${d}`;
}

/** How many crawled pages sit at or below a folder. */
export function pagesIn(urls: readonly string[], domain: string, path: string): number {
  const seen = new Set<string>();
  for (const url of urls) {
    if (!isOwnUrl(url, domain)) continue;
    let p = "";
    try {
      p = new URL(url).pathname;
    } catch {
      continue;
    }
    if (`${p.replace(/\/+$/, "")}/`.startsWith(path)) seen.add(urlKey(url));
  }
  return seen.size;
}

/** The folders a run checks: the ticked ones, else the biggest `count` of the crawl. */
export function sectionsToCheck(ticked: readonly string[], count: number, urls: readonly string[], domain: string): SectionSuggestion[] {
  if (ticked.length) return ticked.map((path) => ({ path, pages: pagesIn(urls, domain, path) }));
  return suggestSections(urls, domain, count);
}

export interface CrawledPage {
  url: string;
  statusCode: number;
  indexable: boolean;
}

export interface IndexedList {
  urls: string[];
  /** "gsc": pages with Search Console impressions; "crawl": the crawl's indexable 200 pages. */
  source: "gsc" | "crawl";
  /** How many pages the list had before the cap. */
  size: number;
}

/**
 * The indexed pages, most impressions first (Search Console), or shallowest-first as crawled. Only the
 * site's own pages, each once, capped at `cap`.
 */
export function indexedPages(pages: readonly CrawledPage[], gsc: readonly { url: string; impressions: number }[] | null | undefined, domain: string, cap: number): IndexedList {
  const unique = (urls: string[]) => {
    const seen = new Set<string>();
    return urls.filter((u) => {
      const k = urlKey(u);
      if (seen.has(k) || !isOwnUrl(u, domain)) return false;
      seen.add(k);
      return true;
    });
  };
  const withImpressions = (gsc ?? []).filter((r) => r.url && r.impressions > 0).sort((a, b) => b.impressions - a.impressions);
  if (withImpressions.length) {
    const urls = unique(withImpressions.map((r) => r.url));
    return { urls: urls.slice(0, cap), source: "gsc", size: urls.length };
  }
  const urls = unique(pages.filter((p) => p.indexable && p.statusCode === 200).map((p) => p.url));
  return { urls: urls.slice(0, cap), source: "crawl", size: urls.length };
}
