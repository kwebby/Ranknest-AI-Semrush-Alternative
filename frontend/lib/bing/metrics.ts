/**
 * Turns a Bing snapshot into what the Bing page shows (BingMetricsResponse), for the same two 28-day
 * windows as Search Console (searchWindows):
 *
 *   clicks, impressions   Bing's daily site totals (every vertical, Chat too) for the window's days
 *   position              impression-weighted over the top query rows of the window's weeks, using
 *                         AvgImpressionPosition × BING_POSITION_SCALE; rows with no impressions or
 *                         no position are skipped (Bing has no site-level position)
 *   click position        click-weighted AvgClickPosition, skipping -1
 *   queries and pages     the weekly buckets whose date falls inside the window, added up
 *
 * Pure: no I/O, so the same snapshot always gives the same answer.
 */

import { pctChange, propertyBaseUrl, propertyDisplayName, propertyShape } from "@/lib/gsc/core";
import type { DateWindow, MetricDelta, PositionBucket } from "@/lib/gsc/types";
import { pageKey, queryKey } from "@/lib/search/keys";
import { BING_POSITION_SCALE, bingSiteCovers, bingWindowLabel, inWindow, oneDecimal, scalePosition, searchWindows, shortDate, siteHost, siteName, sitePath, weeksIn } from "./core";
import type {
  AiPerformance,
  BingDay,
  BingMetricsResponse,
  BingNote,
  BingPagePart,
  BingPageRow,
  BingQueryRow,
  BingSnapshot,
  BingTotals,
  BingWeek,
  BingWeekRow,
  BingWindow,
} from "./types";

/** One query or page, added up over some weeks. Positions are scaled, full precision. */
export interface BingAggregate {
  /** The text as Bing first wrote it. */
  text: string;
  clicks: number;
  impressions: number;
  position: number | null;
  clickPosition: number | null;
  /** Σ position × impressions and its weight, so aggregates can be merged again. */
  posSum: number;
  posWeight: number;
}

interface Acc extends BingAggregate {
  clickSum: number;
  clickWeight: number;
}

/** Adds weekly rows up per key, over the weeks given (all of them when `weeks` is null). */
export function aggregateWeeks(
  rows: BingWeekRow[],
  weeks: ReadonlySet<string> | null,
  keyOf: (text: string) => string,
  scale: number = BING_POSITION_SCALE,
): Map<string, BingAggregate> {
  const by = new Map<string, Acc>();
  for (const r of rows) {
    if (weeks && !weeks.has(r.date)) continue;
    const key = keyOf(r.key);
    let a = by.get(key);
    if (!a) by.set(key, (a = { text: r.key, clicks: 0, impressions: 0, position: null, clickPosition: null, posSum: 0, posWeight: 0, clickSum: 0, clickWeight: 0 }));
    a.clicks += r.clicks;
    a.impressions += r.impressions;
    const pos = scalePosition(r.impressionPosition, scale);
    if (pos !== null && r.impressions > 0) {
      a.posSum += pos * r.impressions;
      a.posWeight += r.impressions;
    }
    const cpos = scalePosition(r.clickPosition, scale);
    if (cpos !== null && r.clicks > 0) {
      a.clickSum += cpos * r.clicks;
      a.clickWeight += r.clicks;
    }
  }
  const out = new Map<string, BingAggregate>();
  for (const [key, a] of by) {
    out.set(key, {
      text: a.text,
      clicks: a.clicks,
      impressions: a.impressions,
      position: a.posWeight ? a.posSum / a.posWeight : null,
      clickPosition: a.clickWeight ? a.clickSum / a.clickWeight : null,
      posSum: a.posSum,
      posWeight: a.posWeight,
    });
  }
  return out;
}

/** The weeks (of those given) in which each query has a query row, keyed by queryKey. */
export function queryWeeks(rows: BingWeekRow[], weeks: ReadonlySet<string> | null): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (weeks && !weeks.has(r.date)) continue;
    const key = queryKey(r.key);
    let set = out.get(key);
    if (!set) out.set(key, (set = new Set()));
    set.add(r.date);
  }
  return out;
}

/**
 * One top query's pages (GetQueryPageStats) inside the query's own numbers. Only the weeks its query
 * rows have count: Bing's page rows can cover weeks GetQueryStats didn't list the query in, and adding
 * those would make the query bigger than it is. The pages, most clicks first, then take what's left of
 * the query's clicks and impressions, so together they never pass the query's totals. Pages left with
 * nothing are dropped.
 */
export function queryPagesWithin(
  pageRows: BingWeekRow[],
  weeks: ReadonlySet<string>,
  query: { clicks: number; impressions: number },
  scale: number = BING_POSITION_SCALE,
): BingAggregate[] {
  const pages = [...aggregateWeeks(pageRows, weeks, pageKey, scale).values()].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  let clicksLeft = Math.max(0, query.clicks);
  let imprLeft = Math.max(0, query.impressions);
  const out: BingAggregate[] = [];
  for (const p of pages) {
    const clicks = Math.min(p.clicks, clicksLeft);
    const impressions = Math.min(p.impressions, imprLeft);
    clicksLeft -= clicks;
    imprLeft -= impressions;
    if (clicks <= 0 && impressions <= 0) continue;
    // The position stays the page's own; its weight is the impressions it keeps.
    const weight = p.position !== null ? impressions : 0;
    out.push({ ...p, clicks, impressions, posSum: p.position !== null ? p.position * weight : 0, posWeight: weight });
  }
  return out;
}

/** Impression-weighted position (and click-weighted click position) over rows, skipping what has none. */
export function rowPositions(rows: BingWeekRow[], weeks: ReadonlySet<string> | null, scale: number = BING_POSITION_SCALE): { position: number | null; clickPosition: number | null } {
  let ps = 0, pw = 0, cs = 0, cw = 0;
  for (const r of rows) {
    if (weeks && !weeks.has(r.date)) continue;
    const pos = scalePosition(r.impressionPosition, scale);
    if (pos !== null && r.impressions > 0) {
      ps += pos * r.impressions;
      pw += r.impressions;
    }
    const cpos = scalePosition(r.clickPosition, scale);
    if (cpos !== null && r.clicks > 0) {
      cs += cpos * r.clicks;
      cw += r.clicks;
    }
  }
  return { position: pw ? ps / pw : null, clickPosition: cw ? cs / cw : null };
}

export const daysIn = (daily: BingDay[], w: DateWindow): BingDay[] => daily.filter((d) => inWindow(d.date, w));

/** The window's totals: clicks and impressions from the daily totals, positions from the query rows. */
export function bingTotals(daily: BingDay[], queries: BingWeekRow[], w: DateWindow, weeks: ReadonlySet<string>, scale: number = BING_POSITION_SCALE): BingTotals {
  let clicks = 0, impressions = 0;
  for (const d of daysIn(daily, w)) {
    clicks += d.clicks;
    impressions += d.impressions;
  }
  const { position, clickPosition } = rowPositions(queries, weeks, scale);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position, clickPosition };
}

/** Search Console's delta: percentage change, and position flipped so up is better. */
export function totalsDelta(previous: { clicks: number; impressions: number; ctr: number; position: number | null }, current: typeof previous): MetricDelta {
  return {
    clicks: pctChange(previous.clicks, current.clicks),
    impressions: pctChange(previous.impressions, current.impressions),
    ctr: pctChange(previous.ctr, current.ctr),
    position: previous.position !== null && current.position !== null ? -pctChange(previous.position, current.position) : 0,
  };
}

/** The window's two sets of weeks, its days, and its label. */
export function bingWindow(snapshot: Pick<BingSnapshot, "daily" | "queries" | "pages">, windows: { cur: DateWindow; prev: DateWindow }): BingWindow {
  const dates = new Set<string>();
  for (const r of snapshot.queries) dates.add(r.date);
  for (const r of snapshot.pages) dates.add(r.date);
  const cur = weeksIn(dates, windows.cur);
  const prev = weeksIn(dates, windows.prev);
  return {
    cur: windows.cur,
    prev: windows.prev,
    weeks: { cur, prev },
    days: { cur: daysIn(snapshot.daily, windows.cur).length, prev: daysIn(snapshot.daily, windows.prev).length },
    label: bingWindowLabel(cur),
  };
}

export function positionBuckets(positions: (number | null)[]): PositionBucket[] {
  const seen = positions.filter((p): p is number => p !== null);
  return [
    { label: "1–3", count: seen.filter((p) => p <= 3).length },
    { label: "4–10", count: seen.filter((p) => p > 3 && p <= 10).length },
    { label: "11–20", count: seen.filter((p) => p > 10 && p <= 20).length },
    { label: "21+", count: seen.filter((p) => p > 20).length },
  ];
}

const byClicks = <T extends { clicks: number; impressions: number }>(a: T, b: T) => b.clicks - a.clicks || b.impressions - a.impressions;
const ctrOf = (clicks: number, impressions: number) => (impressions ? clicks / impressions : 0);

/** The top queries that get their pages fetched (GetQueryPageStats): by clicks in the current window. */
export function topQueriesForPages(snapshot: Pick<BingSnapshot, "daily" | "queries" | "pages">, at: Date, limit = 25): string[] {
  const w = bingWindow(snapshot, searchWindows(at));
  const agg = aggregateWeeks(snapshot.queries, new Set(w.weeks.cur), queryKey);
  return [...agg.values()].sort(byClicks).slice(0, limit).map((a) => a.text);
}

/** Bing's notes for the page: what its numbers are, and what they aren't. */
export function bingNotes(snapshot: BingSnapshot, window: BingWindow): BingNote[] {
  const notes: BingNote[] = [
    { id: "weekly", text: `Bing's query and page rows are weekly (${window.label}); clicks and impressions are its daily totals for the same 28 days.` },
    { id: "chat", text: "Bing's site totals include every kind of result, Copilot chat too. Its query and page rows are its top web searches only, so they add up to less than the totals." },
    { id: "position_scale", text: "Bing sends positions as whole numbers. Whether they need dividing by 10 hasn't been checked on a real account yet, so read them as a guide." },
  ];
  if (snapshot.servedStale) notes.unshift({ id: "stale", text: staleNote(snapshot.generatedAt, snapshot.servedStale.reason) });
  const missing = snapshot.queryPagesMissing?.length ?? 0;
  if (snapshot.queryPagesState === "loading") notes.push({ id: "query_pages", text: "Pages for Bing's top 25 queries are still loading. They appear after a refresh." });
  else if (snapshot.queryPagesState === "partial") {
    const got = snapshot.queryPages?.length ?? 0;
    notes.push({ id: "query_pages", text: `Bing gave pages for ${got} of its top ${got + missing} queries before it stopped answering. The other ${missing} are asked for again after an hour.` });
  } else if (snapshot.queryPagesState === "failed") notes.push({ id: "query_pages", text: "Bing's pages for its top queries couldn't be read this time. They're asked for again after an hour." });
  if (window.days.cur < 28) notes.push({ id: "partial_window", text: `Bing has totals for ${window.days.cur} of the 28 days in this period.` });
  if (!bingSiteCovers(snapshot.bingSite, snapshot.siteUrl)) {
    notes.push({ id: "partial_site", text: `Bing has only ${sitePath(snapshot.bingSite)} of this site (${siteName(snapshot.bingSite)}), so its numbers cover that part only.` });
  }
  const shape = propertyShape(snapshot.siteUrl);
  if (shape === "url-prefix") {
    const path = sitePath(snapshot.siteUrl);
    // Only when Bing's site is wider than the property (not when they're the same folder).
    if ((path !== "/" || siteHost(snapshot.siteUrl) !== siteHost(snapshot.bingSite)) && sitePath(snapshot.bingSite) !== path && bingSiteCovers(snapshot.bingSite, snapshot.siteUrl)) {
      notes.push({ id: "prefix_property", text: `Bing reports the whole site ${siteName(snapshot.bingSite)}; this Search Console property covers ${siteName(snapshot.siteUrl)} only.` });
    }
  }
  if (snapshot.failed.length) notes.push({ id: "failed_parts", text: `Some of Bing's data couldn't be read: ${snapshot.failed.map(failedPartName).join(", ")}.` });
  return notes;
}

/** "Showing Bing data from 4 Dec; Bing couldn't be reached." */
export function staleNote(generatedAt: string, reason: "failed" | "throttled"): string {
  const from = shortDate(generatedAt.slice(0, 10));
  return reason === "throttled"
    ? `Showing Bing data from ${from}; Bing is limiting requests from this key, so it's fetched again after an hour.`
    : `Showing Bing data from ${from}; Bing couldn't be reached. It's fetched again on a later visit.`;
}

const PART_NAMES: Record<string, string> = { crawl: "crawl stats", crawlIssues: "crawl issues", links: "links", sitemaps: "sitemaps", quota: "submission quota" };
export const failedPartName = (part: string): string => PART_NAMES[part] ?? part;

/** Everything GET /api/bing/metrics answers, from a snapshot. Windows are those of the snapshot's day. */
export function buildBingMetrics(snapshot: BingSnapshot, aiPerformance: AiPerformance | null, scale: number = BING_POSITION_SCALE): BingMetricsResponse {
  const windows = searchWindows(new Date(snapshot.generatedAt));
  const window = bingWindow(snapshot, windows);
  const curWeeks = new Set(window.weeks.cur);
  const prevWeeks = new Set(window.weeks.prev);

  const totals = bingTotals(snapshot.daily, snapshot.queries, windows.cur, curWeeks, scale);
  const previous = bingTotals(snapshot.daily, snapshot.queries, windows.prev, prevWeeks, scale);

  // Week by week, the top query rows added up.
  const byWeek = new Map<string, BingWeekRow[]>();
  for (const r of snapshot.queries) byWeek.set(r.date, [...(byWeek.get(r.date) ?? []), r]);
  const weekly: BingWeek[] = [...byWeek.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, rows]) => {
      const clicks = rows.reduce((s, r) => s + r.clicks, 0);
      const impressions = rows.reduce((s, r) => s + r.impressions, 0);
      return { date, clicks, impressions, ctr: ctrOf(clicks, impressions), position: oneDecimal(rowPositions(rows, null, scale).position) };
    });

  const curQ = aggregateWeeks(snapshot.queries, curWeeks, queryKey, scale);
  const prevQ = aggregateWeeks(snapshot.queries, prevWeeks, queryKey, scale);
  const curQWeeks = queryWeeks(snapshot.queries, curWeeks);
  const pagesOf = new Map<string, BingPagePart[]>();
  for (const qp of snapshot.queryPages ?? []) {
    const key = queryKey(qp.query);
    const q = curQ.get(key);
    // Its pages, within the weeks and the numbers of its own query rows (none when it has none).
    const pages = q ? queryPagesWithin(qp.rows, curQWeeks.get(key) ?? new Set(), q, scale) : [];
    pagesOf.set(key, pages.map((p) => ({ page: p.text, clicks: p.clicks, impressions: p.impressions, position: oneDecimal(p.position) })));
  }
  const topQueries: BingQueryRow[] = [...curQ.entries()]
    .map(([key, q]) => {
      const before = prevQ.get(key);
      return {
        query: q.text,
        clicks: q.clicks,
        impressions: q.impressions,
        ctr: ctrOf(q.clicks, q.impressions),
        position: oneDecimal(q.position),
        clickPosition: oneDecimal(q.clickPosition),
        previous: { clicks: before?.clicks ?? 0, impressions: before?.impressions ?? 0, position: oneDecimal(before?.position ?? null) },
        pages: pagesOf.get(key) ?? null,
      };
    })
    .sort(byClicks)
    .slice(0, 100);

  const curP = aggregateWeeks(snapshot.pages, curWeeks, pageKey, scale);
  const prevP = aggregateWeeks(snapshot.pages, prevWeeks, pageKey, scale);
  const topPages: BingPageRow[] = [...curP.entries()]
    .map(([key, p]) => {
      const before = prevP.get(key);
      return {
        page: p.text,
        clicks: p.clicks,
        impressions: p.impressions,
        ctr: ctrOf(p.clicks, p.impressions),
        position: oneDecimal(p.position),
        clickPosition: oneDecimal(p.clickPosition),
        previous: { clicks: before?.clicks ?? 0, impressions: before?.impressions ?? 0, position: oneDecimal(before?.position ?? null) },
      };
    })
    .sort(byClicks)
    .slice(0, 100);

  const crawl = [...snapshot.crawl].sort((a, b) => (a.date < b.date ? -1 : 1));
  const round = (t: BingTotals): BingTotals => ({ ...t, position: oneDecimal(t.position), clickPosition: oneDecimal(t.clickPosition) });
  return {
    state: "ok",
    property: { siteUrl: snapshot.siteUrl, displayName: propertyDisplayName(snapshot.siteUrl), baseUrl: propertyBaseUrl(snapshot.siteUrl) },
    bingSite: snapshot.bingSite,
    generatedAt: snapshot.generatedAt,
    rev: snapshot.rev,
    window,
    totals: round(totals),
    previous: round(previous),
    delta: totalsDelta(previous, totals),
    daily: [...snapshot.daily],
    weekly,
    topQueries,
    topPages,
    positionBuckets: positionBuckets([...curQ.values()].map((q) => q.position)),
    crawl: { days: crawl, latest: crawl[crawl.length - 1] ?? null },
    crawlIssues: snapshot.crawlIssues,
    links: snapshot.links,
    sitemaps: snapshot.sitemaps,
    quota: snapshot.quota,
    aiPerformance,
    queryPages: snapshot.queryPagesState,
    ...(snapshot.queryPagesMissing?.length ? { queryPagesMissing: [...snapshot.queryPagesMissing] } : {}),
    ...(snapshot.servedStale ? { stale: { reason: snapshot.servedStale.reason, since: snapshot.generatedAt } } : {}),
    notes: bingNotes(snapshot, window),
    failed: snapshot.failed,
  };
}
