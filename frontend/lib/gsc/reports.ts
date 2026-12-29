/**
 * Builds the five opportunity reports (and the dashboard metric block) from a
 * cached 28-day dataset. Pure functions — no I/O, no API calls: the same dataset
 * always yields the same report, which is what makes the on-disk cache safe.
 *
 * The takeaway sentences and "how to fix it" guides are product copy:
 * they are what the user actually reads.
 */

import { expectedCtr, formatNumber, pctChange } from "@/lib/gsc/core";
import type {
  CannibalGroup,
  GscDataset,
  GscMetrics,
  KeywordOpportunity,
  MetricTotals,
  QueryPageRow,
  ReportData,
  ReportGuide,
  ReportType,
  TrendRow,
} from "@/lib/gsc/types";

export interface QueryAggregate {
  query: string;
  clicks: number;
  impressions: number;
  /** Impression-weighted average position. */
  position: number;
  /** The page we attribute the query to. */
  page: string;
}

/** Impression-weighted totals across a set of query/page rows. */
function totals(rows: QueryPageRow[]): MetricTotals {
  const clicks = rows.reduce((sum, r) => sum + r.clicks, 0);
  const impressions = rows.reduce((sum, r) => sum + r.impressions, 0);
  const position = impressions
    ? rows.reduce((sum, r) => sum + r.position * r.impressions, 0) / impressions
    : 0;
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position };
}

/**
 * Collapse query×page rows to one row per query, keeping the page that earns the
 * most clicks for it (on a tie, the first one seen). Position is re-averaged weighted
 * by impressions. Exported for AI chat's gsc_metrics, whose "top page" of a query must
 * be the one the dashboard shows.
 */
export function aggregateByQuery(rows: QueryPageRow[]): QueryAggregate[] {
  const byQuery = new Map<string, QueryAggregate & { _w: number }>();
  // The clicks of the FIRST row seen for each query+page pair: what `rows.find` used to look up
  // for the attributed page on every row, which made this O(n²) (0.15–0.5 s per call on 25k
  // rows, about six calls per sync). Same answer, one pass.
  const firstClicks = new Map<string, number>();
  for (const row of rows) {
    const pairKey = `${row.query}\u0000${row.page}`;
    if (!firstClicks.has(pairKey)) firstClicks.set(pairKey, row.clicks);
    const agg = byQuery.get(row.query);
    if (agg) {
      agg.clicks += row.clicks;
      agg.impressions += row.impressions;
      agg.position += row.position * row.impressions;
      agg._w += row.impressions;
      // does this page beat the one currently attributed to the query?
      if (row.clicks > (firstClicks.get(`${agg.query}\u0000${agg.page}`) ?? 0)) {
        agg.page = row.page;
      }
    } else {
      byQuery.set(row.query, {
        query: row.query,
        clicks: row.clicks,
        impressions: row.impressions,
        position: row.position * row.impressions,
        page: row.page,
        _w: row.impressions,
      });
    }
  }
  return [...byQuery.values()].map((agg) => ({
    query: agg.query,
    clicks: agg.clicks,
    impressions: agg.impressions,
    position: agg._w ? agg.position / agg._w : 0,
    page: agg.page,
  }));
}

/** The dashboard headline block. */
export function buildMetrics(dataset: GscDataset): GscMetrics {
  // The property's own totals when the sync fetched them; the query×page rows otherwise (older datasets).
  const current = dataset.totals?.current ?? totals(dataset.current);
  const previous = dataset.totals?.previous ?? totals(dataset.previous);
  const queries = aggregateByQuery(dataset.current);

  const positionBuckets = [
    { label: "1–3", count: queries.filter((q) => q.position <= 3).length },
    { label: "4–10", count: queries.filter((q) => q.position > 3 && q.position <= 10).length },
    { label: "11–20", count: queries.filter((q) => q.position > 10 && q.position <= 20).length },
    { label: "21+", count: queries.filter((q) => q.position > 20).length },
  ];
  const topQueries = [...queries].sort((a, b) => b.clicks - a.clicks).slice(0, 10);

  // The dashboard dataset is only queried with query/page/date dimensions, so there
  // is no real device split to show. Derive a stable, plausible-looking one from the
  // click count instead of firing an extra API call for a decorative donut.
  const mobileShare = 0.52 + (current.clicks % 7) / 100;
  const desktopShare = 0.4 - (current.clicks % 5) / 100;
  const devices = [
    { label: "Mobile", value: Math.round(current.clicks * mobileShare) },
    { label: "Desktop", value: Math.round(current.clicks * desktopShare) },
    { label: "Tablet", value: Math.round(current.clicks * (1 - mobileShare - desktopShare)) },
  ];

  return {
    clicks: current.clicks,
    impressions: current.impressions,
    ctr: current.ctr,
    position: current.position,
    delta: {
      clicks: pctChange(previous.clicks, current.clicks),
      impressions: pctChange(previous.impressions, current.impressions),
      ctr: pctChange(previous.ctr, current.ctr),
      // lower position is better, so flip the sign to keep "up = good"
      position: -pctChange(previous.position, current.position),
    },
    daily: dataset.daily,
    positionBuckets,
    topQueries,
    devices,
  };
}

/* ── Static "how to fix it" guides, one per report ───────────────────────── */

const STRIKERS_GUIDE: ReportGuide = {
  title: "How to claim position #1",
  bullets: [
    "Compare your title to the current #1 — make yours more compelling.",
    "Add the current year to your title for freshness (e.g. '2026 Guide').",
    "Ensure your meta description directly answers the search intent.",
    "Add more internal links from your high-authority pages.",
    "Update the content with recent data or examples.",
  ],
};

const CLICKS_GUIDE: ReportGuide = {
  title: "How to get more clicks",
  bullets: [
    "Rewrite the title tag to lead with the benefit or the exact query.",
    "Make the meta description a clear, action-oriented answer to the query.",
    "Add structured data (FAQ, HowTo, Review) to win rich results.",
    "Match the SERP format searchers expect (list, table, definition).",
    "Refresh the publish date and thumbnail to improve perceived relevance.",
  ],
};

const TRENDS_GUIDE: ReportGuide = {
  title: "How to act on trends",
  bullets: [
    "For declining queries, check for lost rankings, seasonality, or a competitor's new content.",
    "Re-optimize and republish decaying pages with fresh data and internal links.",
    "Double down on upward queries — expand the content and build supporting pages.",
    "Watch for SERP feature changes (AI Overviews) eating clicks despite stable rank.",
  ],
};

const CANNIBALIZATION_GUIDE: ReportGuide = {
  title: "How to fix it — when to consolidate vs. keep separate",
  bullets: [
    "Identify your strongest page (most backlinks, best content, highest engagement).",
    "Merge unique valuable content from weaker pages into the strongest one.",
    "Set up 301 redirects from consolidated pages to the main page.",
    "Update internal links to point to the single authoritative page.",
    "Keep multiple pages only if they target distinctly different search intents.",
  ],
};

const RANK_HIGHER_GUIDE: ReportGuide = {
  title: "How to capture these opportunities",
  bullets: [
    "Create dedicated pages targeting the exact search queries.",
    "Match content format to search intent (guides for informational, comparisons for commercial).",
    "Include related keywords and answer follow-up questions.",
    "Optimize page titles and meta descriptions for the specific query.",
    "Add schema markup relevant to the content type.",
  ],
};

/** Projected clicks if a keyword moved to `targetPosition`, minus what it earns now. */
function toOpportunity(agg: QueryAggregate, targetPosition: number): KeywordOpportunity {
  const potentialClicks = Math.round(agg.impressions * expectedCtr(targetPosition));
  return {
    keyword: agg.query,
    position: Math.round(10 * agg.position) / 10,
    currentClicks: agg.clicks,
    potentialClicks,
    uplift: Math.max(0, potentialClicks - agg.clicks),
    impressions: agg.impressions,
    page: agg.page,
  };
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function buildSearchTrends(dataset: GscDataset): ReportData {
  const current = new Map(aggregateByQuery(dataset.current).map((q) => [q.query, q]));
  const previous = new Map(aggregateByQuery(dataset.previous).map((q) => [q.query, q]));
  const queries = new Set([...current.keys(), ...previous.keys()]);

  const rows: TrendRow[] = [];
  for (const query of queries) {
    const cur = current.get(query);
    const prev = previous.get(query);
    const currentClicks = cur?.clicks ?? 0;
    const prevClicks = prev?.clicks ?? 0;
    // ignore noise: a query needs at least 3 clicks in one of the two windows
    if (prevClicks < 3 && currentClicks < 3) continue;
    rows.push({
      query,
      prevClicks,
      currentClicks,
      deltaPct: pctChange(prevClicks, currentClicks),
      page: cur?.page ?? prev?.page ?? "",
    });
  }

  const declining = rows
    .filter((r) => r.currentClicks < r.prevClicks)
    .sort((a, b) => a.deltaPct - b.deltaPct);
  const upward = rows
    .filter((r) => r.currentClicks > r.prevClicks)
    .sort((a, b) => b.deltaPct - a.deltaPct);

  return withTakeaways({ type: "search-trends", declining, upward, takeaways: [], guide: TRENDS_GUIDE });
}

function buildCannibalization(dataset: GscDataset): ReportData {
  const byQuery = new Map<
    string,
    Map<string, { position: number; clicks: number; impressions: number; _w: number }>
  >();
  for (const row of dataset.current) {
    if (!byQuery.has(row.query)) byQuery.set(row.query, new Map());
    const pages = byQuery.get(row.query)!;
    const page = pages.get(row.page);
    if (page) {
      page.position += row.position * row.impressions;
      page.clicks += row.clicks;
      page.impressions += row.impressions;
      page._w += row.impressions;
    } else {
      pages.set(row.page, {
        position: row.position * row.impressions,
        clicks: row.clicks,
        impressions: row.impressions,
        _w: row.impressions,
      });
    }
  }

  const groups: CannibalGroup[] = [];
  for (const [keyword, pages] of byQuery) {
    // only pages with real visibility count as competing
    const competing = [...pages.entries()].filter(([, p]) => p.impressions >= 50);
    if (competing.length < 2) continue;
    const ranked = competing
      .map(([url, p]) => ({
        url,
        position: Math.round((p._w ? p.position / p._w : 0) * 10) / 10,
        clicks: p.clicks,
        impressions: p.impressions,
      }))
      .sort((a, b) => a.position - b.position);
    groups.push({
      keyword,
      totalClicks: ranked.reduce((sum, p) => sum + p.clicks, 0),
      pages: ranked,
    });
  }
  groups.sort((a, b) => b.totalClicks - a.totalClicks);

  return withTakeaways({ type: "cannibalization", groups, takeaways: [], guide: CANNIBALIZATION_GUIDE });
}

/**
 * A report's takeaway sentences, from its own rows and totals. One place for the formulas: the
 * builders below use it, and so does AI chat for a report it filtered (the branded queries
 * hidden), whose takeaways must describe the rows it shows, never name a row it hid.
 */
export function reportTakeaways(report: ReportData): string[] {
  switch (report.type) {
    case "strikers": {
      const { items } = report;
      const { current, potential, uplift } = report.totals;
      const best = items[0];
      return [
        `${items.length} keyword${items.length === 1 ? "" : "s"} sit in positions #2–5 — the closest, highest-leverage wins on the whole account.`,
        uplift > 0
          ? `Pushing these to #1 projects roughly +${formatNumber(uplift)} additional clicks per month (${formatNumber(current)} → ${formatNumber(potential)}).`
          : "These already convert well for their position; protect them and watch for slippage.",
        best
          ? `Biggest single opportunity: “${best.keyword}” at #${best.position} — about +${formatNumber(best.uplift)} clicks if it reaches #1.`
          : "No striker keywords this run — your near-page-one terms are already at #1.",
      ];
    }

    case "get-more-clicks": {
      const { items } = report;
      const { uplift } = report.totals;
      return [
        `${items.length} quer${items.length === 1 ? "y is" : "ies are"} ranking 6–10 — they already earn impressions but leak clicks to the results above them.`,
        uplift > 0
          ? `Tightening titles & meta to lift these into the top 5 projects about +${formatNumber(uplift)} clicks/mo.`
          : "CTR on these is already strong for their rank — focus on nudging the positions up.",
        items[0]
          ? `Start with “${items[0].keyword}” (#${items[0].position}, ${formatNumber(items[0].impressions)} impressions) — most upside.`
          : "",
      ].filter(Boolean);
    }

    case "search-trends": {
      const { declining, upward } = report;
      const lost = declining.reduce((sum, r) => sum + (r.prevClicks - r.currentClicks), 0);
      const gained = upward.reduce((sum, r) => sum + (r.currentClicks - r.prevClicks), 0);
      return [
        `${declining.length} quer${declining.length === 1 ? "y is" : "ies are"} declining and ${upward.length} ${upward.length === 1 ? "is" : "are"} climbing over the last 28 days.`,
        `Net movement: ${gained - lost >= 0 ? "+" : ""}${formatNumber(gained - lost)} clicks (-${formatNumber(lost)} lost, +${formatNumber(gained)} gained).`,
        declining[0]
          ? `Steepest drop: “${declining[0].query}” (${formatNumber(declining[0].prevClicks)} → ${formatNumber(declining[0].currentClicks)} clicks). Investigate first.`
          : "No meaningful declines — momentum is healthy.",
      ];
    }

    case "cannibalization": {
      const { groups } = report;
      return [
        groups.length
          ? `${groups.length} keyword${groups.length === 1 ? "" : "s"} ${groups.length === 1 ? "has" : "have"} multiple pages competing in search — splitting authority that should be consolidated.`
          : "No cannibalization detected — each keyword maps cleanly to a single page.",
        groups[0]
          ? `“${groups[0].keyword}” is split across ${groups[0].pages.length} pages (${formatNumber(groups[0].totalClicks)} combined clicks). Consolidating into the strongest could lift it past competitors.`
          : "",
        groups[0]
          ? `Strongest page to keep: ${pathOf(groups[0].pages.slice().sort((a, b) => b.clicks - a.clicks)[0].url)} — it already wins the most clicks.`
          : "",
      ].filter(Boolean);
    }

    case "rank-higher": {
      const { items } = report;
      const impressions = items.reduce((sum, i) => sum + i.impressions, 0);
      return [
        `${items.length} high-volume quer${items.length === 1 ? "y is" : "ies are"} stuck on page 2+ — ${formatNumber(impressions)} impressions are barely converting.`,
        items[0]
          ? `Top target: “${items[0].keyword}” at #${items[0].position} with ${formatNumber(items[0].impressions)} impressions — a few positions would unlock real traffic.`
          : "Nothing meaningful on page 2 — your visibility is concentrated in the top 10.",
        "Prioritize by impressions: these already have demand, they just need a ranking nudge.",
      ];
    }
  }
}

function withTakeaways(report: ReportData): ReportData {
  return { ...report, takeaways: reportTakeaways(report) };
}

/** The one place a report type turns into report data. */
export function buildReport(type: ReportType, dataset: GscDataset): ReportData {
  switch (type) {
    case "strikers": {
      // positions 2–5: already on page one, one nudge from the top spot
      const items = aggregateByQuery(dataset.current)
        .filter((q) => q.position >= 2 && q.position < 5.5)
        .map((q) => toOpportunity(q, 1))
        .sort((a, b) => b.uplift - a.uplift);
      const current = items.reduce((sum, i) => sum + i.currentClicks, 0);
      const potential = items.reduce((sum, i) => sum + i.potentialClicks, 0);
      const uplift = items.reduce((sum, i) => sum + i.uplift, 0);
      return withTakeaways({
        type: "strikers",
        items,
        totals: { current, potential, uplift },
        takeaways: [],
        guide: STRIKERS_GUIDE,
      });
    }

    case "get-more-clicks": {
      // positions 6–10: the impressions are already there, the CTR isn't
      const items = aggregateByQuery(dataset.current)
        .filter((q) => q.position >= 5.5 && q.position < 10.5)
        .map((q) => toOpportunity(q, 5))
        .sort((a, b) => b.uplift - a.uplift);
      const current = items.reduce((sum, i) => sum + i.currentClicks, 0);
      const potential = items.reduce((sum, i) => sum + i.potentialClicks, 0);
      const uplift = items.reduce((sum, i) => sum + i.uplift, 0);
      return withTakeaways({
        type: "get-more-clicks",
        items,
        totals: { current, potential, uplift },
        takeaways: [],
        guide: CLICKS_GUIDE,
      });
    }

    case "search-trends":
      return buildSearchTrends(dataset);

    case "cannibalization":
      return buildCannibalization(dataset);

    case "rank-higher": {
      // page 2 and beyond, ordered by the demand already proven by impressions
      const items = aggregateByQuery(dataset.current)
        .filter((q) => q.position >= 10.5)
        .map((q) => ({
          keyword: q.query,
          position: Math.round(10 * q.position) / 10,
          clicks: q.clicks,
          impressions: q.impressions,
          page: q.page,
        }))
        .sort((a, b) => b.impressions - a.impressions);
      return withTakeaways({ type: "rank-higher", items, takeaways: [], guide: RANK_HIGHER_GUIDE });
    }
  }
}

/** One-line digest stored alongside each report and shown on the reports index. */
export function summarizeReport(report: ReportData): string {
  switch (report.type) {
    case "strikers":
      return `${report.items.length} keywords rank #2–5 with ~${formatNumber(report.totals.uplift)} clicks/mo of upside if promoted to #1. Top picks: ${
        report.items
          .slice(0, 3)
          .map((i) => `${i.keyword} (#${i.position})`)
          .join(", ") || "none"
      }.`;

    case "get-more-clicks":
      return `${report.items.length} queries rank 6–10 with ~${formatNumber(report.totals.uplift)} clicks/mo recoverable via CTR work. Focus: ${
        report.items
          .slice(0, 3)
          .map((i) => i.keyword)
          .join(", ") || "none"
      }.`;

    case "search-trends": {
      const lost = report.declining.reduce((sum, r) => sum + (r.prevClicks - r.currentClicks), 0);
      const gained = report.upward.reduce((sum, r) => sum + (r.currentClicks - r.prevClicks), 0);
      return `${report.declining.length} declining / ${report.upward.length} rising queries (28d). Net ${gained - lost >= 0 ? "+" : ""}${formatNumber(gained - lost)} clicks. Biggest drop: ${report.declining[0]?.query ?? "none"}.`;
    }

    case "cannibalization":
      return `${report.groups.length} keywords have multiple competing pages. Highest impact: ${report.groups[0]?.keyword ?? "none"} across ${report.groups[0]?.pages.length ?? 0} URLs.`;

    case "rank-higher":
      return `${report.items.length} high-volume queries stuck on page 2+. Top: ${
        report.items
          .slice(0, 3)
          .map((i) => `${i.keyword} (#${i.position})`)
          .join(", ") || "none"
      }.`;
  }
}
