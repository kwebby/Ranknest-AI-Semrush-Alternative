/**
 * Pure indexation logic: turning Google's coverage strings into our own status
 * vocabulary, assembling the coverage report, choosing which URLs are worth spending
 * inspection quota on, and the built-in (non-AI) "why isn't this indexed" answer.
 *
 * Pure — no I/O.
 */

import type {
  CrawlSnapshot,
  IndexStatus,
  IndexationPage,
  IndexationReport,
  InspectionResult,
  PageRecommendation,
  SitemapSummary,
} from "@/lib/gsc/types";

/** Google's per-property daily cap on the URL Inspection API. */
export const INSPECT_DAILY_LIMIT = 2000;

/**
 * Map `indexStatusResult` onto our six-way status. coverageState is free text that
 * Google localises and reworks, so match on substrings and fall back to the verdict.
 * Order matters: "Submitted and indexed" contains "indexed", but so does
 * "Crawled - currently not indexed", hence the explicit "not indexed" exclusion first.
 */
export function statusFromInspection(result: InspectionResult): IndexStatus {
  const state = (result.coverageState ?? "").toLowerCase();
  if (!state) return result.verdict === "FAIL" ? "error" : "unknown";

  if (state.includes("indexed") && !state.includes("not indexed")) return "indexed";
  if (state.includes("crawled") && state.includes("not indexed")) return "crawled-not-indexed";
  if ((state.includes("discovered") && state.includes("not indexed")) || state.includes("unknown to google")) {
    return "discovered-not-indexed";
  }
  if (
    state.includes("noindex") ||
    state.includes("excluded") ||
    state.includes("canonical") ||
    state.includes("duplicate") ||
    state.includes("redirect") ||
    state.includes("blocked") ||
    state.includes("alternate") ||
    state.includes("not found") ||
    state.includes("404") ||
    state.includes("soft 404") ||
    state.includes("forbidden") ||
    state.includes("unauthorized")
  ) {
    return "excluded";
  }
  return result.verdict === "PASS" ? "indexed" : "excluded";
}

/** Statuses that represent a real problem — these sort to the top of the table. */
const isNotIndexed = (status: IndexStatus): boolean =>
  status === "crawled-not-indexed" ||
  status === "discovered-not-indexed" ||
  status === "excluded" ||
  status === "error";

/**
 * Which URLs to spend inspection quota on: only pages with zero impressions (a page
 * earning impressions is demonstrably indexed), never re-inspecting anything checked
 * in the last `staleDays`. Never-inspected pages come first, then sitemap users.
 */
export function pickInspectCandidates(pages: IndexationPage[], staleDays = 7): IndexationPage[] {
  const maxAge = 24 * staleDays * 3_600_000;
  const now = Date.now();
  return pages
    .filter((p) => p.impressions === 0)
    .filter((p) => !p.inspectedAt || now - new Date(p.inspectedAt).getTime() > maxAge)
    .sort((a, b) => {
      const aInspected = +!!a.inspectedAt;
      const bInspected = +!!b.inspectedAt;
      return aInspected !== bInspected
        ? aInspected - bInspected
        : Number(b.inSitemap) - Number(a.inSitemap);
    });
}

export interface IndexationInput {
  siteUrl: string;
  displayName: string;
  generatedAt: string;
  /** Every URL found in the property's sitemaps. */
  sitemapUrls: Set<string>;
  sitemaps: SitemapSummary[];
  /** Search Console traffic per page over the cached 28-day window. */
  impressionsByPage: Map<string, { impressions: number; clicks: number }>;
  /** Previously inspected pages, so a rebuild never loses inspection results. */
  saved: Map<string, IndexationPage>;
  quotaUsedToday: number;
}

/**
 * Merge the three sources of truth — sitemaps, GSC traffic, and past inspections —
 * into one page universe. Impressions win over everything: a page Google is sending
 * traffic to is indexed regardless of what a stale inspection said.
 */
export function buildIndexationReport(input: IndexationInput): IndexationReport {
  const {
    siteUrl,
    displayName,
    generatedAt,
    sitemapUrls,
    sitemaps,
    impressionsByPage,
    saved,
    quotaUsedToday,
  } = input;

  const pages: IndexationPage[] = [
    ...new Set([...sitemapUrls, ...impressionsByPage.keys(), ...saved.keys()]),
  ].map((url) => {
    const traffic = impressionsByPage.get(url);
    const previous = saved.get(url);
    const impressions = traffic?.impressions ?? 0;
    const clicks = traffic?.clicks ?? 0;
    const inSitemap = sitemapUrls.has(url);

    let status: IndexStatus;
    if (impressions > 0) {
      status = "indexed";
    } else if (previous?.inspectedAt && previous.coverageState !== undefined) {
      status = statusFromInspection(previous);
    } else if (previous?.status && previous.status !== "indexed") {
      // keep a prior verdict, but never inherit "indexed" without evidence
      status = previous.status;
    } else {
      status = "unknown";
    }

    return {
      url,
      inSitemap,
      impressions,
      clicks,
      status,
      coverageState: previous?.coverageState,
      verdict: previous?.verdict,
      robotsTxtState: previous?.robotsTxtState,
      indexingState: previous?.indexingState,
      lastCrawlTime: previous?.lastCrawlTime,
      pageFetchState: previous?.pageFetchState,
      googleCanonical: previous?.googleCanonical,
      userCanonical: previous?.userCanonical,
      inspectedAt: previous?.inspectedAt,
      crawl: previous?.crawl,
      ai: previous?.ai,
    };
  });

  // problems first, then unknown, then healthy; within a tier, biggest pages first
  pages.sort((a, b) => {
    const aTier = isNotIndexed(a.status) ? 0 : a.status === "unknown" ? 1 : 2;
    const bTier = isNotIndexed(b.status) ? 0 : b.status === "unknown" ? 1 : 2;
    return aTier !== bTier ? aTier - bTier : b.impressions - a.impressions || a.url.localeCompare(b.url);
  });

  const submitted = sitemapUrls.size;
  const indexed = pages.filter((p) => p.status === "indexed").length;
  const excluded = pages.filter((p) => p.status === "excluded").length;
  const errors = pages.filter((p) => p.status === "error").length;
  const unknown = pages.filter((p) => p.status === "unknown").length;
  const notIndexed = pages.filter((p) => isNotIndexed(p.status)).length;
  const inspected = pages.filter((p) => p.inspectedAt).length;

  return {
    siteUrl,
    displayName,
    generatedAt,
    sitemaps,
    totals: {
      universe: pages.length,
      submitted,
      indexed,
      notIndexed,
      excluded,
      errors,
      unknown,
      inspected,
      coveragePct: pages.length ? Math.round((indexed / pages.length) * 1000) / 10 : 0,
    },
    quota: { usedToday: quotaUsedToday, limit: INSPECT_DAILY_LIMIT },
    pages,
  };
}

/**
 * The built-in diagnosis, used verbatim when no AI provider is configured and as the
 * fallback/merge base when the model call fails or returns partial JSON.
 */
export function heuristicRecommendation(
  page: IndexationPage,
  crawl?: CrawlSnapshot,
): PageRecommendation {
  const recommendations: string[] = [];
  let whyNotIndexed = "";
  let priority: PageRecommendation["priority"] = "medium";
  const state = (page.coverageState ?? page.status).toLowerCase();

  if (crawl?.hasNoindex || state.includes("noindex")) {
    whyNotIndexed =
      "The page carries a noindex directive, so Google is deliberately keeping it out of the index.";
    recommendations.push(
      "Remove the `noindex` from the robots meta tag / X-Robots-Tag header if this page should rank.",
    );
    priority = "high";
  } else if (page.userCanonical && page.googleCanonical && page.userCanonical !== page.googleCanonical) {
    whyNotIndexed = `Google chose a different canonical (${page.googleCanonical}) than the one you declared (${page.userCanonical}), so this URL is treated as a duplicate.`;
    recommendations.push(
      "Align the declared canonical with the page you actually want indexed, or differentiate the content.",
    );
    recommendations.push(
      "Add unique title, meta description and on-page content so Google sees it as distinct.",
    );
    priority = "high";
  } else if (state.includes("crawled") && state.includes("not indexed")) {
    whyNotIndexed =
      "Google crawled the page but decided it wasn't worth indexing — usually a content quality / value signal.";
    recommendations.push("Strengthen the content: depth, originality, and clear search intent match.");
    recommendations.push(
      "Add internal links from strong, related pages to pass authority and context.",
    );
    priority = "high";
  } else if (state.includes("discovered") && state.includes("not indexed")) {
    whyNotIndexed =
      "Google knows the URL exists but hasn't crawled it yet — often a crawl-budget or internal-linking gap.";
    recommendations.push("Add internal links so the page is discoverable from indexed pages.");
    recommendations.push(
      "Ensure it's in an up-to-date sitemap and request indexing in Search Console.",
    );
    priority = "medium";
  } else if (state.includes("blocked") || page.robotsTxtState === "DISALLOWED") {
    whyNotIndexed = "robots.txt is blocking Google from crawling this URL.";
    recommendations.push("Unblock the path in robots.txt if it should be indexed.");
    priority = "high";
  } else if (page.status === "unknown") {
    whyNotIndexed = "This URL hasn't been inspected yet, so its index status is unknown.";
    recommendations.push("Run an inspection to fetch the authoritative status from Google.");
    priority = "low";
  } else {
    whyNotIndexed = page.coverageState
      ? `Status from Google: ${page.coverageState}.`
      : "Page is not currently indexed.";
    recommendations.push("Inspect the page and review the canonical, robots, and content signals.");
  }

  // crawl-derived extras, appended regardless of which branch fired above
  if (crawl && crawl.wordCount > 0 && crawl.wordCount < 300) {
    recommendations.push(`Thin content (~${crawl.wordCount} words) — expand to fully cover the topic.`);
  }
  if (crawl && !crawl.title) recommendations.push("Add a descriptive <title> tag.");
  if (crawl && !crawl.metaDescription) recommendations.push("Add a meta description.");

  return {
    whyNotIndexed,
    recommendations,
    priority,
    generatedAt: new Date().toISOString(),
    model: "heuristic",
  };
}
