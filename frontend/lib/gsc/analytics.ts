/**
 * Assembles the Search Analytics explorer report from the seven raw API responses
 * the service fetches in parallel (query×page, country, device, search appearance,
 * daily, and the previous window's totals + daily).
 *
 * Everything is pre-sliced into the four keyword views the UI offers so the client
 * never has to re-sort 25k rows: topTraffic / topRanking / emerging / zeroClick.
 *
 * Pure.
 */

import { pctChange } from "@/lib/gsc/core";
import type {
  AnalyticsKeyword,
  AnalyticsReport,
  DailyPoint,
  DateWindow,
  DimensionRow,
  MetricTotals,
  RangeKey,
  SearchAnalyticsRow,
} from "@/lib/gsc/types";

export interface AnalyticsInput {
  siteUrl: string;
  displayName: string;
  range: RangeKey;
  /** The current window, echoed into the report so the UI can label the date span. */
  window: DateWindow;
  generatedAt: string;
  queryPage: SearchAnalyticsRow[];
  countries: SearchAnalyticsRow[];
  devices: SearchAnalyticsRow[];
  appearance: SearchAnalyticsRow[];
  daily: SearchAnalyticsRow[];
  /**
   * Undimensioned previous-window query, i.e. a single totals row. Only a stand-in for
   * `previousDaily` when that came back empty: both are aggregated by property, so either is the
   * same basis as the current window's `daily`.
   */
  previousTotals: SearchAnalyticsRow[];
  previousDaily: SearchAnalyticsRow[];
}

function totals(rows: SearchAnalyticsRow[]): MetricTotals {
  const clicks = rows.reduce((sum, r) => sum + (r.clicks ?? 0), 0);
  const impressions = rows.reduce((sum, r) => sum + (r.impressions ?? 0), 0);
  const position = impressions
    ? rows.reduce((sum, r) => sum + (r.position ?? 0) * (r.impressions ?? 0), 0) / impressions
    : 0;
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position };
}

/** Single-dimension rows (country / device / appearance), best-performing first. */
function dimensionRows(rows: SearchAnalyticsRow[]): DimensionRow[] {
  return rows
    .map((r) => ({
      key: r.keys?.[0] ?? "",
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: r.ctr ?? (r.impressions ? (r.clicks ?? 0) / r.impressions : 0),
      position: r.position ?? 0,
    }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
}

function dailyPoints(rows: SearchAnalyticsRow[]): DailyPoint[] {
  return rows
    .map((r) => ({
      date: r.keys?.[0] ?? "",
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Collapse query×page rows to one row per query, attributed to its best page. */
function keywordsFromQueryPage(rows: SearchAnalyticsRow[]): AnalyticsKeyword[] {
  const byQuery = new Map<
    string,
    { clicks: number; impressions: number; posW: number; pages: Map<string, number> }
  >();

  for (const row of rows) {
    const [query = "", page = ""] = row.keys ?? [];
    if (!query) continue;
    const agg = byQuery.get(query) ?? { clicks: 0, impressions: 0, posW: 0, pages: new Map<string, number>() };
    const clicks = row.clicks ?? 0;
    const impressions = row.impressions ?? 0;
    agg.clicks += clicks;
    agg.impressions += impressions;
    agg.posW += (row.position ?? 0) * impressions;
    agg.pages.set(page, (agg.pages.get(page) ?? 0) + clicks);
    byQuery.set(query, agg);
  }

  const out: AnalyticsKeyword[] = [];
  for (const [query, agg] of byQuery) {
    const bestPage = [...agg.pages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    out.push({
      query,
      clicks: agg.clicks,
      impressions: agg.impressions,
      ctr: agg.impressions ? agg.clicks / agg.impressions : 0,
      position: agg.impressions ? agg.posW / agg.impressions : 0,
      page: bestPage,
    });
  }
  return out;
}

/**
 * Both windows' totals, computed the same way: from the by-date rows, which Search Console
 * aggregates by property like its own Performance report. The query×page rows cannot give a
 * total: they leave out anonymised queries, count an impression once per page that showed, and
 * stop at the 25,000-row limit. Totalling them for the current window only, against a
 * by-property total for the previous one, made every delta lean down (clicks −30% on flat
 * traffic when 30% of clicks came from anonymised queries).
 */
function windowTotals(input: AnalyticsInput): { current: MetricTotals; previous: MetricTotals } {
  return {
    current: totals(input.daily),
    previous: totals(input.previousDaily.length ? input.previousDaily : input.previousTotals),
  };
}

export function buildAnalytics(input: AnalyticsInput): AnalyticsReport {
  const { current, previous } = windowTotals(input);
  const keywords = keywordsFromQueryPage(input.queryPage);

  const all = [...keywords].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  const topTraffic = all.filter((k) => k.clicks > 0).slice(0, 200);
  const topRanking = [...keywords]
    .filter((k) => k.position > 0 && k.position <= 10 && k.impressions >= 1)
    .sort((a, b) => a.position - b.position)
    .slice(0, 200);
  // lots of impressions but almost no clicks — a title/meta problem, not a rank one
  const emerging = [...keywords]
    .filter((k) => k.impressions >= 100 && k.clicks < 10)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 200);
  const zeroClick = [...keywords]
    .filter((k) => k.clicks === 0 && k.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 200);

  return {
    range: input.range,
    generatedAt: input.generatedAt,
    property: { siteUrl: input.siteUrl, displayName: input.displayName },
    window: input.window,
    totals: current,
    previousTotals: previous,
    delta: {
      clicks: pctChange(previous.clicks, current.clicks),
      impressions: pctChange(previous.impressions, current.impressions),
      ctr: pctChange(previous.ctr, current.ctr),
      // lower position is better — flip so a positive delta always reads as good
      position: -pctChange(previous.position, current.position),
    },
    daily: dailyPoints(input.daily),
    previousDaily: dailyPoints(input.previousDaily),
    countries: dimensionRows(input.countries).slice(0, 200),
    devices: dimensionRows(input.devices),
    appearance: dimensionRows(input.appearance),
    keywords: { all, topTraffic, topRanking, emerging, zeroClick },
  };
}
