/**
 * One internal-link analysis, end to end: load the URL universe → crawl every page →
 * classify each link as content or boilerplate → find the opportunities → build the map.
 * Progress is reported after each phase so /api/internal-links/status can show it live.
 *
 * Runs unbounded (minutes on a large site), which is why it is driven by the in-memory
 * job runner in lib/internal-links/jobs rather than awaited inside a request.
 *
 * Server-only.
 */

import { keptOutBy } from "@/lib/http/agent";
import { buildIlMap, type IlBuiltMap, type IlEdgeSeed, type IlPageSeed } from "./build";
import { crawlPages } from "./crawl";
import { loadSourceUrls, type IlSourceUrl } from "./sources";
import { brandTokens, buildSuggestions } from "./suggest";
import type { IlSource } from "./types";

export interface IlProgress {
  phase: string;
  done: number;
  total: number;
}

const SOURCE_LABEL: Record<IlSource, string> = {
  gsc: "Search Console (indexed)",
  kb: "Knowledge Base",
  sitemap: "sitemap",
};

const EMPTY_SOURCE_ERROR: Record<IlSource, string> = {
  gsc: "No indexed pages found in Search Console for this property.",
  kb: "The Knowledge Base is empty — crawl your site in the KB tool first.",
  sitemap: "No URLs found in the site's sitemap.",
};

const CRAWL_CONCURRENCY = 6;
/** A target reached from at least half the crawled pages is nav/footer chrome, not a real vote. */
const BOILERPLATE_MIN_SOURCES = 5;

/** Last path segment, prettified — the fallback when neither the source nor the page has a title. */
function titleFromUrl(url: string): string {
  try {
    return (new URL(url).pathname.replace(/\/$/, "").split("/").filter(Boolean).pop() || "Home")
      .replace(/\.\w+$/, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return url;
  }
}

export async function analyzeInternalLinks(
  property: string,
  source: IlSource,
  onProgress?: (progress: IlProgress) => void,
): Promise<IlBuiltMap> {
  const report = (phase: string, done = 0, total = 0): void => onProgress?.({ phase, done, total });
  const label = SOURCE_LABEL[source];

  report(`Loading URLs from ${label}`);
  const seeds = await loadSourceUrls(source, property).catch((err: Error) => {
    // Prefix with the source so "not_connected" reads as "Search Console (indexed): not_connected".
    throw new Error(`${label}: ${err.message || "could not load URLs"}`);
  });
  if (!seeds.length) throw new Error(EMPTY_SOURCE_ERROR[source]);

  // First seed wins — sources can list the same normalised URL twice.
  const seedByUrl = new Map<string, IlSourceUrl>();
  for (const seed of seeds) if (!seedByUrl.has(seed.url)) seedByUrl.set(seed.url, seed);
  const urls = [...seedByUrl.keys()];

  report("Crawling pages (links + content)", 0, urls.length);
  const crawled = await crawlPages(urls, CRAWL_CONCURRENCY, (done, total) =>
    report("Crawling pages (links + content)", done, total),
  );

  // A map of a site nobody was let into would show every page as an orphan.
  const read = [...crawled.values()];
  if (read.length && read.every((page) => page.keptOut)) throw new Error(`${keptOutBy(new URL(urls[0]).hostname)}, so its links can't be mapped.`);

  const pages: IlPageSeed[] = [...seedByUrl.values()].map((seed) => {
    const page = crawled.get(seed.url);
    return {
      url: seed.url,
      title: seed.title || page?.title || titleFromUrl(seed.url),
      indexed: seed.indexed,
      coverageState: seed.coverageState,
      topQuery: seed.topQuery,
      words: page ? page.content.split(/\s+/).filter(Boolean).length : undefined,
      // What the fetch saw, so the link map can show broken pages and redirects. A page robots.txt keeps from us isn't broken.
      status: page?.keptOut ? undefined : page?.status,
      redirectTo: page?.redirectTo,
    };
  });

  report("Building the link graph");
  const known = new Set(urls);
  const rawLinks = [...crawled.values()]
    .flatMap((page) => page.links)
    .filter((link) => known.has(link.source) && known.has(link.target));

  // How many DISTINCT pages link to each target — repeated anchors on one page don't count.
  const sourcesByTarget = new Map<string, Set<string>>();
  for (const link of rawLinks) {
    let sources = sourcesByTarget.get(link.target);
    if (!sources) sourcesByTarget.set(link.target, (sources = new Set()));
    sources.add(link.source);
  }
  const boilerplateThreshold = Math.max(BOILERPLATE_MIN_SOURCES, Math.floor(0.5 * urls.length));
  const edges: IlEdgeSeed[] = rawLinks.map((link) => ({
    source: link.source,
    target: link.target,
    anchor: link.anchor,
    nofollow: link.nofollow,
    position: link.position,
    placement: (sourcesByTarget.get(link.target)?.size ?? 0) >= boilerplateThreshold ? "boilerplate" : "content",
  }));

  report("Finding link opportunities (content analysis)");
  const suggestions = buildSuggestions(pages, edges, crawled, brandTokens(property));

  report("Building the map");
  return {
    ...buildIlMap({ property, demo: false, pages, edges, suggestions }),
    note: `Source: ${label} · ${urls.length} pages crawled`,
  };
}
