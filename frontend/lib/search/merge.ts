/**
 * How Google's and Bing's rows are put together. Pure: no I/O, the same inputs always give the same answer.
 *
 *   clicks, impressions   Google + Bing
 *   CTR                   clicks ÷ impressions (never an average of two CTRs)
 *   position              Σ(position × impressions) ÷ Σ impressions, over rows with impressions and a
 *                         position above 0 (Search Console's `position`, Bing's AvgImpressionPosition ×
 *                         BING_POSITION_SCALE)
 *   matching              queries on queryKey, pages on pageKey (lib/search/keys)
 *   site totals           Google's property totals + Bing's daily totals (Chat included); query and page
 *                         tables use each engine's rows
 *
 * bingDataset() shapes a Bing snapshot like a Search Console dataset, and mergeDatasets() adds the two,
 * so lib/gsc/reports' buildReport and buildMetrics run unchanged on Bing or Both. Every merged row keeps
 * its parts (ReportSplit), so a page can say which part is Google and which is Bing.
 */

import { BING_POSITION_SCALE } from "@/lib/bing/core";
import { aggregateWeeks, bingWindow, daysIn, queryPagesWithin, queryWeeks, rowPositions, type BingAggregate } from "@/lib/bing/metrics";
import type { BingSnapshot, BingWindow } from "@/lib/bing/types";
import { pctChange } from "@/lib/gsc/core";
import type { DailyPoint, DateWindow, GscDataset, MetricDelta, MetricTotals, QueryPageRow } from "@/lib/gsc/types";
import { pageKey, queryKey, queryPageKey } from "./keys";
import type { EngineDay, EnginePart, EngineSplit, MergedPageRow, MergedQueryRow, ReportSplit } from "./types";

/* ── parts ───────────────────────────────────────────────────────────────── */

/** A running sum of one engine's rows: clicks, impressions, and the weighted position's two halves. */
export interface Tally {
  clicks: number;
  impressions: number;
  posSum: number;
  posWeight: number;
}

export const emptyTally = (): Tally => ({ clicks: 0, impressions: 0, posSum: 0, posWeight: 0 });

/** Adds a row in: its position counts only with impressions and a position above 0. */
export function addRow(t: Tally, clicks: number, impressions: number, position: number | null): Tally {
  t.clicks += clicks;
  t.impressions += impressions;
  if (position !== null && position > 0 && impressions > 0) {
    t.posSum += position * impressions;
    t.posWeight += impressions;
  }
  return t;
}

export function tallyPart(t: Tally): EnginePart {
  return { clicks: t.clicks, impressions: t.impressions, ctr: t.impressions ? t.clicks / t.impressions : 0, position: t.posWeight ? t.posSum / t.posWeight : null };
}

/** Both engines' parts as one: sums, CTR from the sums, position weighted by each part's impressions. */
export function mergeParts(...parts: (EnginePart | null | undefined)[]): EnginePart {
  const t = emptyTally();
  for (const p of parts) if (p) addRow(t, p.clicks, p.impressions, p.position);
  return tallyPart(t);
}

/** Search Console's totals as a part (position 0 there means none). */
export const totalsPart = (t: MetricTotals): EnginePart => ({ clicks: t.clicks, impressions: t.impressions, ctr: t.ctr, position: t.position > 0 ? t.position : null });

/** A part as Search Console's totals (no position is 0 there). */
export const partTotals = (p: EnginePart): MetricTotals => ({ clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position ?? 0 });

/** Impression-weighted totals of query×page rows (lib/gsc/reports' fallback for older datasets). */
export function rowsTotals(rows: QueryPageRow[]): MetricTotals {
  const t = emptyTally();
  for (const r of rows) addRow(t, r.clicks, r.impressions, r.position);
  // Search Console's own fallback weighs every row, even one without a position: kept the same here.
  const impressions = t.impressions;
  const position = impressions ? rows.reduce((s, r) => s + r.position * r.impressions, 0) / impressions : 0;
  return { clicks: t.clicks, impressions, ctr: impressions ? t.clicks / impressions : 0, position };
}

/** Percentage change, position flipped so up is better (as lib/gsc/reports buildMetrics). */
export function deltaOf(previous: EnginePart, current: EnginePart): MetricDelta {
  return {
    clicks: pctChange(previous.clicks, current.clicks),
    impressions: pctChange(previous.impressions, current.impressions),
    ctr: pctChange(previous.ctr, current.ctr),
    position: previous.position !== null && current.position !== null ? -pctChange(previous.position, current.position) : 0,
  };
}

/* ── Bing as a Search Console dataset ────────────────────────────────────── */

export interface BingDataset {
  dataset: GscDataset;
  window: BingWindow;
  /** Positions of the window's query rows (Bing has no site-level position). */
  positions: { current: number | null; previous: number | null };
}

/**
 * One window's query×page rows from Bing's weekly rows. Queries with known pages (the top 25) get a row
 * per page, and whatever the page rows leave out goes to the page with the most clicks, so a query's
 * rows always add up to its own numbers, and never to more: its page rows count only in the weeks its
 * query rows have, and are capped at the query's totals (queryPagesWithin). Other queries get one row
 * with page "" (Bing doesn't say).
 */
function bingRows(snapshot: BingSnapshot, weeks: ReadonlySet<string>, scale: number): QueryPageRow[] {
  const queries = aggregateWeeks(snapshot.queries, weeks, queryKey, scale);
  const weeksOf = queryWeeks(snapshot.queries, weeks);
  const pagesOf = new Map<string, BingAggregate[]>();
  for (const qp of snapshot.queryPages ?? []) {
    const key = queryKey(qp.query);
    const q = queries.get(key);
    if (!q) continue;
    const pages = queryPagesWithin(qp.rows, weeksOf.get(key) ?? new Set(), q, scale);
    if (pages.length) pagesOf.set(key, pages);
  }
  const rows: QueryPageRow[] = [];
  for (const [key, q] of queries) {
    const pages = pagesOf.get(key);
    if (!pages) {
      rows.push({ query: q.text, page: "", clicks: q.clicks, impressions: q.impressions, ctr: q.impressions ? q.clicks / q.impressions : 0, position: q.position ?? 0 });
      continue;
    }
    const restClicks = Math.max(0, q.clicks - pages.reduce((s, p) => s + p.clicks, 0));
    const restImpr = Math.max(0, q.impressions - pages.reduce((s, p) => s + p.impressions, 0));
    pages.forEach((p, i) => {
      const clicks = p.clicks + (i === 0 ? restClicks : 0);
      const impressions = p.impressions + (i === 0 ? restImpr : 0);
      rows.push({ query: q.text, page: p.text, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: p.position ?? q.position ?? 0 });
    });
  }
  return rows;
}

const toDaily = (days: { date: string; clicks: number; impressions: number }[]): DailyPoint[] => days.map((d) => ({ date: d.date, clicks: d.clicks, impressions: d.impressions }));

/**
 * A Bing snapshot shaped like Search Console's 28-day dataset, for the windows given (the Google
 * dataset's own, so the two compare like for like). Its totals are Bing's daily totals for the
 * window's days, with the query rows' position.
 */
export function bingDataset(snapshot: BingSnapshot, windows: { cur: DateWindow; prev: DateWindow }, scale: number = BING_POSITION_SCALE): BingDataset {
  const window = bingWindow(snapshot, windows);
  const cur = new Set(window.weeks.cur);
  const prev = new Set(window.weeks.prev);
  const total = (w: DateWindow, weeks: ReadonlySet<string>): { totals: MetricTotals; position: number | null } => {
    let clicks = 0, impressions = 0;
    for (const d of daysIn(snapshot.daily, w)) {
      clicks += d.clicks;
      impressions += d.impressions;
    }
    const { position } = rowPositions(snapshot.queries, weeks, scale);
    return { totals: { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: position ?? 0 }, position };
  };
  const now = total(windows.cur, cur);
  const before = total(windows.prev, prev);
  return {
    dataset: {
      current: bingRows(snapshot, cur, scale),
      previous: bingRows(snapshot, prev, scale),
      daily: toDaily(daysIn(snapshot.daily, windows.cur)),
      windowDays: 28,
      totals: { current: now.totals, previous: before.totals },
    },
    window,
    positions: { current: now.position, previous: before.position },
  };
}

/* ── grouping one engine's rows ──────────────────────────────────────────── */

interface QueryGroup {
  text: string;
  tally: Tally;
  /** Clicks per page (pageKey → its text and clicks), for the page a query is attributed to. */
  pages: Map<string, { text: string; clicks: number; order: number }>;
}

/** One engine's rows per query (queryKey). */
export function groupQueries(rows: QueryPageRow[]): Map<string, QueryGroup> {
  const out = new Map<string, QueryGroup>();
  let order = 0;
  for (const r of rows) {
    const key = queryKey(r.query);
    let g = out.get(key);
    if (!g) out.set(key, (g = { text: r.query, tally: emptyTally(), pages: new Map() }));
    addRow(g.tally, r.clicks, r.impressions, r.position);
    if (r.page) {
      const pk = pageKey(r.page);
      const p = g.pages.get(pk);
      if (p) p.clicks += r.clicks;
      else g.pages.set(pk, { text: r.page, clicks: r.clicks, order: order++ });
    }
  }
  return out;
}

/** The page with the most clicks (the first seen on a tie), or "". */
export function topPage(g: QueryGroup | undefined): string {
  if (!g) return "";
  let best: { text: string; clicks: number; order: number } | null = null;
  for (const p of g.pages.values()) if (!best || p.clicks > best.clicks || (p.clicks === best.clicks && p.order < best.order)) best = p;
  return best?.text ?? "";
}

/** One engine's rows per page (pageKey). Rows with no page are left out. */
export function groupPages(rows: QueryPageRow[]): Map<string, { text: string; tally: Tally }> {
  const out = new Map<string, { text: string; tally: Tally }>();
  for (const r of rows) {
    if (!r.page) continue;
    const key = pageKey(r.page);
    let g = out.get(key);
    if (!g) out.set(key, (g = { text: r.page, tally: emptyTally() }));
    addRow(g.tally, r.clicks, r.impressions, r.position);
  }
  return out;
}

/* ── Google + Bing datasets ──────────────────────────────────────────────── */

/**
 * Merges one window's rows. Rows match on (queryKey, pageKey). A Bing row with no page goes to the page
 * Google shows most for that query (Google's text and page are kept), or stays without a page when
 * Google doesn't have the query. Positions are re-weighted by impressions.
 */
export function mergeRows(google: QueryPageRow[], bing: QueryPageRow[]): { rows: QueryPageRow[]; parts: Map<string, { google: Tally; bing: Tally }> } {
  const gq = groupQueries(google);
  const merged = new Map<string, { query: string; page: string; t: Tally; g: Tally; b: Tally }>();
  const slot = (query: string, page: string) => {
    const id = queryPageKey(query, page);
    let m = merged.get(id);
    if (!m) merged.set(id, (m = { query, page, t: emptyTally(), g: emptyTally(), b: emptyTally() }));
    return m;
  };
  for (const r of google) {
    const m = slot(r.query, r.page);
    addRow(m.t, r.clicks, r.impressions, r.position);
    addRow(m.g, r.clicks, r.impressions, r.position);
  }
  for (const r of bing) {
    const key = queryKey(r.query);
    const g = gq.get(key);
    const page = r.page || topPage(g);
    const m = slot(g?.text ?? r.query, page);
    // Google's spelling of a page wins when both have it.
    const bPos = r.position > 0 ? r.position : null;
    addRow(m.t, r.clicks, r.impressions, bPos);
    addRow(m.b, r.clicks, r.impressions, bPos);
  }
  const rows: QueryPageRow[] = [];
  const parts = new Map<string, { google: Tally; bing: Tally }>();
  for (const [id, m] of merged) {
    const p = tallyPart(m.t);
    rows.push({ query: m.query, page: m.page, clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position ?? 0 });
    parts.set(id, { google: m.g, bing: m.b });
  }
  return { rows, parts };
}

/** Day by day, each engine's part and the sum (dates either engine has). */
export function engineDays(google: DailyPoint[] | null, bing: DailyPoint[] | null): EngineDay[] {
  const by = new Map<string, EngineDay>();
  const day = (date: string) => {
    let d = by.get(date);
    if (!d) by.set(date, (d = { date, clicks: 0, impressions: 0, google: null, bing: null }));
    return d;
  };
  for (const p of google ?? []) {
    const d = day(p.date);
    d.google = { clicks: p.clicks, impressions: p.impressions };
    d.clicks += p.clicks;
    d.impressions += p.impressions;
  }
  for (const p of bing ?? []) {
    const d = day(p.date);
    d.bing = { clicks: p.clicks, impressions: p.impressions };
    d.clicks += p.clicks;
    d.impressions += p.impressions;
  }
  return [...by.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

const tallyOrNull = (t: Tally | undefined): EnginePart | null => (t && (t.impressions > 0 || t.clicks > 0) ? tallyPart(t) : null);

/** Each merged query's and page's parts, keyed as report rows are (queryKey, queryPageKey). */
function splitOf(current: Map<string, { google: Tally; bing: Tally }>, gPrev: QueryPageRow[], bPrev: QueryPageRow[]): ReportSplit {
  const queries: ReportSplit["queries"] = {};
  const pages: ReportSplit["pages"] = {};
  const byQuery = new Map<string, { google: Tally; bing: Tally }>();
  for (const [id, p] of current) {
    pages[id] = { google: tallyOrNull(p.google), bing: tallyOrNull(p.bing) };
    const q = id.slice(0, id.indexOf("\t"));
    const acc = byQuery.get(q) ?? { google: emptyTally(), bing: emptyTally() };
    for (const engine of ["google", "bing"] as const) {
      const t = p[engine];
      acc[engine].clicks += t.clicks;
      acc[engine].impressions += t.impressions;
      acc[engine].posSum += t.posSum;
      acc[engine].posWeight += t.posWeight;
    }
    byQuery.set(q, acc);
  }
  const prevClicks = (rows: QueryPageRow[]) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(queryKey(r.query), (m.get(queryKey(r.query)) ?? 0) + r.clicks);
    return m;
  };
  const gp = prevClicks(gPrev);
  const bp = prevClicks(bPrev);
  for (const q of new Set([...byQuery.keys(), ...gp.keys(), ...bp.keys()])) {
    const acc = byQuery.get(q);
    queries[q] = {
      current: { google: tallyOrNull(acc?.google), bing: tallyOrNull(acc?.bing) },
      previous: { google: gp.get(q) ?? 0, bing: bp.get(q) ?? 0 },
    };
  }
  return { queries, pages };
}

/** A split for one engine alone (Bing's reports): every part is that engine's. */
export function singleSplit(engine: "google" | "bing", dataset: GscDataset): ReportSplit {
  const parts = new Map<string, { google: Tally; bing: Tally }>();
  for (const r of dataset.current) {
    const id = queryPageKey(r.query, r.page);
    const p = parts.get(id) ?? { google: emptyTally(), bing: emptyTally() };
    addRow(p[engine], r.clicks, r.impressions, r.position > 0 ? r.position : null);
    parts.set(id, p);
  }
  return splitOf(parts, engine === "google" ? dataset.previous : [], engine === "bing" ? dataset.previous : []);
}

export interface MergedDataset {
  dataset: GscDataset;
  split: ReportSplit;
  totals: { current: EngineSplit; previous: EngineSplit };
}

/**
 * Google's dataset plus Bing's (from bingDataset with Google's windows): rows merged, daily series
 * added, and totals as Google's property totals + Bing's daily totals with a merged position.
 */
export function mergeDatasets(google: GscDataset, bing: GscDataset): MergedDataset {
  const cur = mergeRows(google.current, bing.current);
  const prev = mergeRows(google.previous, bing.previous);
  const gCur = totalsPart(google.totals?.current ?? rowsTotals(google.current));
  const gPrev = totalsPart(google.totals?.previous ?? rowsTotals(google.previous));
  const bCur = totalsPart(bing.totals?.current ?? rowsTotals(bing.current));
  const bPrev = totalsPart(bing.totals?.previous ?? rowsTotals(bing.previous));
  const daily = engineDays(google.daily, bing.daily).map((d) => ({ date: d.date, clicks: d.clicks, impressions: d.impressions }));
  return {
    dataset: {
      current: cur.rows,
      previous: prev.rows,
      daily,
      windowDays: google.windowDays,
      totals: { current: partTotals(mergeParts(gCur, bCur)), previous: partTotals(mergeParts(gPrev, bPrev)) },
    },
    split: splitOf(cur.parts, google.previous, bing.previous),
    totals: { current: { google: gCur, bing: bCur }, previous: { google: gPrev, bing: bPrev } },
  };
}

/* ── the Performance page's tables ───────────────────────────────────────── */

const byClicks = <T extends { clicks: number; impressions: number }>(a: T, b: T) => b.clicks - a.clicks || b.impressions - a.impressions;

/**
 * Top queries with each engine's part. `google` and `bing` are each engine's query×page rows for the
 * current and previous windows; either may be null (that engine isn't in this view).
 */
export function mergeQueryTables(
  google: { current: QueryPageRow[]; previous: QueryPageRow[] } | null,
  bing: { current: QueryPageRow[]; previous: QueryPageRow[] } | null,
  limit = 50,
): MergedQueryRow[] {
  const gq = groupQueries(google?.current ?? []);
  const bq = groupQueries(bing?.current ?? []);
  const gp = groupQueries(google?.previous ?? []);
  const bp = groupQueries(bing?.previous ?? []);
  const rows: MergedQueryRow[] = [];
  for (const key of new Set([...gq.keys(), ...bq.keys()])) {
    const g = gq.get(key), b = bq.get(key);
    const parts: EngineSplit = { google: google ? tallyOrNull(g?.tally) : null, bing: bing ? tallyOrNull(b?.tally) : null };
    const total = mergeParts(parts.google, parts.bing);
    const pg = gp.get(key)?.tally, pb = bp.get(key)?.tally;
    rows.push({
      query: g?.text ?? b?.text ?? key,
      key,
      ...total,
      page: topPage(g) || topPage(b),
      parts,
      previous: {
        clicks: (pg?.clicks ?? 0) + (pb?.clicks ?? 0),
        impressions: (pg?.impressions ?? 0) + (pb?.impressions ?? 0),
        google: google ? (pg?.clicks ?? 0) : null,
        bing: bing ? (pb?.clicks ?? 0) : null,
      },
    });
  }
  return rows.sort(byClicks).slice(0, limit);
}

/** Top pages with each engine's part. Bing's come from its own page table (GetPageStats). */
export function mergePageTables(google: Map<string, { text: string; tally: Tally }> | null, bing: Map<string, { text: string; tally: Tally }> | null, limit = 50): MergedPageRow[] {
  const rows: MergedPageRow[] = [];
  for (const key of new Set([...(google?.keys() ?? []), ...(bing?.keys() ?? [])])) {
    const g = google?.get(key), b = bing?.get(key);
    const parts: EngineSplit = { google: google ? tallyOrNull(g?.tally) : null, bing: bing ? tallyOrNull(b?.tally) : null };
    rows.push({ page: g?.text ?? b?.text ?? key, key, ...mergeParts(parts.google, parts.bing), parts });
  }
  return rows.sort(byClicks).slice(0, limit);
}

/** Bing's page table for a window, as tallies keyed by pageKey. */
export function bingPageTallies(snapshot: BingSnapshot, weeks: ReadonlySet<string>, scale: number = BING_POSITION_SCALE): Map<string, { text: string; tally: Tally }> {
  const out = new Map<string, { text: string; tally: Tally }>();
  for (const [key, a] of aggregateWeeks(snapshot.pages, weeks, pageKey, scale)) {
    out.set(key, { text: a.text, tally: { clicks: a.clicks, impressions: a.impressions, posSum: a.posSum, posWeight: a.posWeight } });
  }
  return out;
}
