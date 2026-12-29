/**
 * The indexation feature's orchestration: build the coverage report, spend URL
 * Inspection quota on the URLs most likely to be broken, and produce a per-page
 * diagnosis.
 *
 * The page universe is the union of three sources — sitemap URLs, pages Search
 * Console reports traffic for, and pages we've inspected before — because none of
 * them alone is complete. Inspection results are expensive (2000/day/property) so
 * they're persisted and merged into every later rebuild rather than re-fetched.
 *
 * Server-only.
 */

import { ambientSignal, anySignal } from "@/lib/ai/agent/signal";
import { propertyBaseUrl, propertyDisplayName } from "@/lib/gsc/core";
import { ensureDataset, isConnected } from "@/lib/gsc/service";
import {
  crawlPage,
  fetchSitemapUrls,
  getAccessToken,
  inspectUrl,
  listSitemaps,
} from "@/lib/gsc/google";
import {
  bumpInspectQuota,
  getInspectQuotaUsed,
  isStale,
  readIndexation,
  saveIndexation,
} from "@/lib/gsc/store";
import {
  INSPECT_DAILY_LIMIT,
  buildIndexationReport,
  heuristicRecommendation,
  pickInspectCandidates,
  statusFromInspection,
} from "@/lib/gsc/indexation";
import { recommendForPage } from "@/lib/gsc/indexation-ai";
import { keptOutBy } from "@/lib/http/agent";
import { namedUs } from "@/lib/http/robots";
import type {
  IndexationPage,
  IndexationReport,
  InspectRunResult,
  SitemapSummary,
} from "@/lib/gsc/types";

/** Hard ceiling on how many sitemap URLs we'll pull into the page universe. */
const MAX_SITEMAP_URLS = 5000;
/** Concurrent URL Inspection calls — Google rate-limits well below this. */
const INSPECT_CONCURRENCY = 6;

/** Search Console traffic per page, from the cached 28-day dataset. */
async function impressionsByPage(
  siteUrl: string,
): Promise<Map<string, { impressions: number; clicks: number }>> {
  const stored = await ensureDataset(siteUrl);
  const byPage = new Map<string, { impressions: number; clicks: number }>();
  for (const row of stored.dataset.current) {
    if (!row.page) continue;
    const entry = byPage.get(row.page) ?? { impressions: 0, clicks: 0 };
    entry.impressions += row.impressions;
    entry.clicks += row.clicks;
    byPage.set(row.page, entry);
  }
  return byPage;
}

/**
 * Submitted-URL counts plus the actual URLs. Summaries come from leaf sitemaps only
 * (an index's own totals would double-count), and if the property has no sitemaps
 * registered at all we still try the conventional /sitemap.xml.
 *
 * Read in the same order as the dashboard's not-indexed pass (lib/gsc/insights
 * sitemapUniverse): the registered sitemaps as Search Console lists them, and inside an
 * index its children newest first (fetchSitemapUrls), so under the URL cap both keep the
 * same, newest, pages. Read oldest first, the newest pages the dashboard flagged were not
 * in this report at all, and no inspection could reach them.
 */
async function collectSitemaps(
  accessToken: string,
  siteUrl: string,
): Promise<{ summaries: SitemapSummary[]; urls: Set<string> }> {
  let entries: Awaited<ReturnType<typeof listSitemaps>> = [];
  try {
    entries = await listSitemaps(accessToken, siteUrl);
  } catch {
    entries = [];
  }

  const leaves = entries.filter((e) => !e.isSitemapsIndex);
  const summaries: SitemapSummary[] = (leaves.length ? leaves : entries).map((e) => ({
    path: e.path,
    submitted: (e.contents ?? []).reduce((sum, c) => sum + (c.submitted ?? 0), 0),
    errors: e.errors ?? 0,
    warnings: e.warnings ?? 0,
    lastDownloaded: e.lastDownloaded,
    isPending: e.isPending,
  }));

  const urls = new Set<string>();
  const roots = entries.length
    ? entries.map((e) => e.path)
    : [propertyBaseUrl(siteUrl) + "sitemap.xml"];
  for (const root of roots) {
    if (urls.size >= MAX_SITEMAP_URLS) break;
    for (const url of await fetchSitemapUrls(root, { maxUrls: MAX_SITEMAP_URLS - urls.size })) {
      urls.add(url);
    }
  }
  return { summaries, urls };
}

/** The coverage report, rebuilt when missing, stale, or when `force` is set. */
export async function getIndexation(
  siteUrl: string,
  opts: { force?: boolean } = {},
): Promise<IndexationReport> {
  const cached = await readIndexation(siteUrl);
  if (!opts.force && cached && !isStale(cached)) return cached;
  if (!(await isConnected())) throw new Error("not_connected");

  const token = await getAccessToken();
  const [{ summaries, urls }, traffic, quotaUsedToday] = await Promise.all([
    collectSitemaps(token ?? "", siteUrl),
    impressionsByPage(siteUrl),
    getInspectQuotaUsed(siteUrl),
  ]);

  // carry every previous inspection forward — quota spent stays spent
  const saved = new Map((cached?.pages ?? []).map((p) => [p.url, p]));
  const report = buildIndexationReport({
    siteUrl,
    displayName: propertyDisplayName(siteUrl),
    generatedAt: new Date().toISOString(),
    sitemapUrls: urls,
    sitemaps: summaries,
    impressionsByPage: traffic,
    saved,
    quotaUsedToday,
  });
  await saveIndexation(report);
  return report;
}

/**
 * Recompute totals/ordering from an in-memory page map without touching Google —
 * used after inspections or a crawl so the report reflects the new statuses
 * immediately. Sitemap membership and traffic are read back off the pages themselves.
 */
function rebuild(
  previous: IndexationReport,
  pages: Map<string, IndexationPage>,
  quotaUsedToday: number,
): IndexationReport {
  const sitemapUrls = new Set([...pages.values()].filter((p) => p.inSitemap).map((p) => p.url));
  const traffic = new Map(
    [...pages.values()].map((p) => [p.url, { impressions: p.impressions, clicks: p.clicks }]),
  );
  return buildIndexationReport({
    siteUrl: previous.siteUrl,
    displayName: previous.displayName,
    generatedAt: new Date().toISOString(),
    sitemapUrls,
    sitemaps: previous.sitemaps,
    impressionsByPage: traffic,
    saved: pages,
    quotaUsedToday,
  });
}

/**
 * Run URL Inspection over a batch. `urls` inspects exactly those pages (ignoring
 * unknown ones); otherwise we auto-pick the highest-value candidates. The batch is
 * clamped to 200, to the caller's `max` (default 12), and to whatever daily quota is
 * left. Individual failures are collected, not thrown — a bad URL must not abort the
 * run and waste the quota already spent.
 *
 * Stop (`signal`, or an AI chat run's ambient Stop) starts no further inspection: the
 * ones already sent finish and are saved and counted, because Google has counted them
 * against the day's quota either way.
 */
export async function inspectUrls(
  siteUrl: string,
  opts: { urls?: string[]; max?: number; signal?: AbortSignal } = {},
): Promise<InspectRunResult> {
  // Read now: the ambient signal belongs to the call that started this, whatever awaits follow.
  const stop = anySignal(opts.signal, ambientSignal());
  if (!(await isConnected())) throw new Error("not_connected");

  const token = await getAccessToken();
  let report = await readIndexation(siteUrl);
  if (!report) report = await getIndexation(siteUrl);

  const pages = new Map(report.pages.map((p) => [p.url, p]));
  const usedToday = await getInspectQuotaUsed(siteUrl);
  const remaining = Math.max(0, INSPECT_DAILY_LIMIT - usedToday);
  const requested = Math.min(opts.max ?? 12, 200);
  const budget = Math.min(requested, remaining);

  const targets = (
    opts.urls?.length
      ? opts.urls.map((url) => pages.get(url)).filter((p): p is IndexationPage => !!p)
      : pickInspectCandidates(report.pages)
  ).slice(0, budget);

  let inspected = 0;
  const errors: string[] = [];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < targets.length && !stop?.aborted) {
      const page = targets[cursor++];
      try {
        const result = await inspectUrl(token ?? "", siteUrl, page.url);
        pages.set(page.url, {
          ...page,
          coverageState: result.coverageState,
          verdict: result.verdict,
          robotsTxtState: result.robotsTxtState,
          indexingState: result.indexingState,
          lastCrawlTime: result.lastCrawlTime,
          pageFetchState: result.pageFetchState,
          googleCanonical: result.googleCanonical,
          userCanonical: result.userCanonical,
          inspectedAt: new Date().toISOString(),
          // traffic still trumps whatever the inspection says
          status: page.impressions > 0 ? "indexed" : statusFromInspection(result),
        });
        inspected++;
      } catch (err) {
        if (errors.length < 3) errors.push((err as Error).message.slice(0, 200));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(INSPECT_CONCURRENCY, targets.length) }, worker));

  const quota = inspected ? await bumpInspectQuota(siteUrl, inspected) : usedToday;
  const next = rebuild(report, pages, quota);
  await saveIndexation(next);
  return { report: next, inspected, quotaExhausted: remaining - inspected <= 0, errors };
}

/**
 * Crawl one page and attach a diagnosis to it. Costs no inspection quota — this is
 * our own fetch plus (optionally) an AI call, so it can be run on demand per row.
 */
export async function recommendUrl(
  siteUrl: string,
  url: string,
): Promise<{ report: IndexationReport; page: IndexationPage }> {
  let report = await readIndexation(siteUrl);
  if (!report) report = await getIndexation(siteUrl);

  const pages = new Map(report.pages.map((p) => [p.url, p]));
  const page = pages.get(url);
  if (!page) throw new Error("unknown_url");

  const crawl = await crawlPage(url);
  // Nothing was read, so there is nothing to ask the AI about: only what Google says.
  const keptOut = namedUs(crawl.error);
  const ai = keptOut
    ? { ...heuristicRecommendation(page), note: `${keptOutBy(new URL(url).hostname)}, so the page wasn't read and the AI wasn't asked. These are the built-in recommendations.` }
    : await recommendForPage(page, crawl);
  const next: IndexationPage = {
    ...page,
    // only the fields the table renders — the full snapshot isn't worth persisting
    crawl: keptOut ? page.crawl : {
      statusCode: crawl.statusCode,
      title: crawl.title,
      wordCount: crawl.wordCount,
      hasNoindex: crawl.hasNoindex,
      canonical: crawl.canonical,
    },
    ai,
  };
  pages.set(url, next);

  const quota = await getInspectQuotaUsed(siteUrl);
  const rebuilt = rebuild(report, pages, quota);
  await saveIndexation(rebuilt);
  return { report: rebuilt, page: next };
}
