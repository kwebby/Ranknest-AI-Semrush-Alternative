/**
 * Google vs Bing (/reports/search-engines): every number the report shows, worked out here from what the
 * engine routes answer (GET /api/search/metrics?engine=both and the `split` of GET /api/gsc/reports
 * ?engine=both), so the page only draws it and the client PDF can say the same things.
 *
 *   totals      each engine's clicks, impressions, CTR and position, the merged ones as the server sends
 *               them (CTR and position are never averaged here), Bing's share of the clicks and how
 *               that share moved on the 28 days before
 *   days        each engine's clicks (or impressions) per day, for the share chart
 *   queries     every query either engine has, with both parts, positions to one decimal, the gap and
 *               its quadrant (page one on each engine or not)
 *   only on     queries and pages one engine shows and the other doesn't
 *   pages       clicks per page on each engine, its Bing share and how far that is from the site's
 *   standouts   3–6 plain sentences from the numbers above, each pointing at the rows it is about
 *
 * Pure: no React, no fetch, nothing client-only, so lib/reports/audit can use it on the server.
 */

import { oneDecimal } from "@/lib/bing/core";
import type { MetricDelta } from "@/lib/gsc/types";
import { pageKey } from "@/lib/search/keys";
import type { EngineDay, EnginePart, EngineSummary, MergedPageRow, ReportSplit, SearchMetricsResponse } from "@/lib/search/types";
import type { QuadrantKey } from "@/components/charts/engines/math";

/* ── numbers in words ────────────────────────────────────────────────────── */

export const fmtInt = (n: number): string => Math.round(n).toLocaleString("en-US");
/** 9.46 → "9.5%". */
export const fmtPct = (n: number, decimals = 1): string => `${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: decimals })}%`;
/** A share of 0–1 as "2.04%". */
export const fmtRate = (r: number): string => `${(100 * r).toFixed(2)}%`;
/** "#4.2", or "—" for none. */
export const fmtPos = (p: number | null): string => (p === null ? "—" : `#${p.toFixed(1)}`);
const plural = (n: number, one: string, many = `${one}s`): string => `${fmtInt(n)} ${n === 1 ? one : many}`;

/** The path of an address ("/guides/tents"), or the text as it came. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname || "/"}${u.search}`;
  } catch {
    return url;
  }
}

/** b ÷ (g + b) in percent, or null when neither has any. */
export function shareOf(google: number | null | undefined, bing: number | null | undefined): number | null {
  const g = Math.max(0, google ?? 0);
  const b = Math.max(0, bing ?? 0);
  return g + b > 0 ? (100 * b) / (g + b) : null;
}

/* ── totals ──────────────────────────────────────────────────────────────── */

export interface EngineTotals {
  clicks: number;
  impressions: number;
  /** 0–1. */
  ctr: number;
  position: number | null;
}

export interface EngineSide {
  engine: "google" | "bing";
  now: EngineTotals;
  before: EngineTotals;
  /** Percentage change on the 28 days before; position's sign is flipped, so above 0 is better. */
  delta: MetricDelta;
  /** "Google: 28 days to 2 Dec", "Bing: 4 weeks to 27 Nov". */
  label: string;
}

export interface TotalsView {
  google: EngineSide | null;
  bing: EngineSide | null;
  /** Google + Bing as the server merged them (CTR from the sums, position weighted by impressions). */
  merged: { now: EngineTotals; delta: MetricDelta };
  /** Bing's share of all search clicks and impressions, in percent; null when neither engine has any. */
  share: { clicks: number | null; impressions: number | null; previousClicks: number | null; previousImpressions: number | null; change: number | null };
}

const sideOf = (s: EngineSummary | null): EngineSide | null =>
  s ? { engine: s.engine, now: { ...s.totals }, before: { ...s.previous }, delta: { ...s.delta }, label: s.label } : null;

export function totalsOf(m: SearchMetricsResponse): TotalsView {
  const google = sideOf(m.parts.google);
  const bing = sideOf(m.parts.bing);
  const clicks = shareOf(google?.now.clicks, bing?.now.clicks);
  const previousClicks = shareOf(google?.before.clicks, bing?.before.clicks);
  return {
    google,
    bing,
    merged: {
      now: { clicks: m.metrics.clicks, impressions: m.metrics.impressions, ctr: m.metrics.ctr, position: m.metrics.position > 0 ? m.metrics.position : null },
      delta: m.metrics.delta,
    },
    share: {
      clicks: bing ? clicks : null,
      impressions: bing ? shareOf(google?.now.impressions, bing.now.impressions) : null,
      previousClicks: bing ? previousClicks : null,
      previousImpressions: bing ? shareOf(google?.before.impressions, bing.before.impressions) : null,
      change: bing && clicks !== null && previousClicks !== null ? clicks - previousClicks : null,
    },
  };
}

/* ── day by day ──────────────────────────────────────────────────────────── */

export interface DaySplit {
  date: string;
  google: number | null;
  bing: number | null;
}

/** Each engine's clicks (or impressions) per day. An engine with no number for a day is null, never 0. */
export function dailySplit(days: readonly EngineDay[], measure: "clicks" | "impressions" = "clicks"): DaySplit[] {
  return days.map((d) => ({ date: d.date, google: d.google ? d.google[measure] : null, bing: d.bing ? d.bing[measure] : null }));
}

/* ── queries ─────────────────────────────────────────────────────────────── */

/** Page one: a position of 10 or better. The quadrants split there. */
export const PAGE_ONE = 10;
/** How many queries the dumbbell compares. */
export const TOP_QUERIES = 50;

export type QuadrantId = "both" | "bing" | "google" | "neither";
export const QUADRANT_IDS: readonly QuadrantId[] = ["both", "bing", "google", "neither"];
export const QUADRANT_NAMES: Record<QuadrantId, string> = {
  both: "Strong on both",
  bing: "Better on Bing",
  google: "Better on Google",
  neither: "Weak on both",
};
/** Where each sits in QuadrantScatter with Google across and Bing up, both reversed (1 is best). */
export const QUADRANT_CORNER: Record<QuadrantId, QuadrantKey> = { both: "topRight", bing: "topLeft", google: "bottomRight", neither: "bottomLeft" };

/** On page one on each engine or not. A position exactly on the split counts as page one. */
export function quadrantFor(google: number, bing: number, split = PAGE_ONE): QuadrantId {
  const g = google <= split;
  const b = bing <= split;
  return g && b ? "both" : b ? "bing" : g ? "google" : "neither";
}

export interface QueryCompare {
  /** queryKey: what both engines' rows were matched on. */
  key: string;
  /** As written in the top queries, else the key. */
  query: string;
  google: EnginePart | null;
  bing: EnginePart | null;
  clicks: number;
  impressions: number;
  /** One decimal, as shown. null when that engine has no position for it. */
  googlePosition: number | null;
  bingPosition: number | null;
  /** Google's position minus Bing's: above 0, Bing ranks it better. null unless both have one. */
  gap: number | null;
  quadrant: QuadrantId | null;
  /** The page that earns it the most clicks, when the top queries say. */
  page: string;
}

const partPos = (p: EnginePart | null): number | null => (p && p.impressions > 0 && p.position !== null && p.position > 0 ? oneDecimal(p.position) : null);
const has = (p: EnginePart | null | undefined): p is EnginePart => !!p && (p.clicks > 0 || p.impressions > 0);

function queryRow(key: string, query: string, google: EnginePart | null, bing: EnginePart | null, page: string): QueryCompare {
  const g = has(google) ? google : null;
  const b = has(bing) ? bing : null;
  const googlePosition = partPos(g);
  const bingPosition = partPos(b);
  const both = googlePosition !== null && bingPosition !== null;
  return {
    key,
    query,
    google: g,
    bing: b,
    clicks: (g?.clicks ?? 0) + (b?.clicks ?? 0),
    impressions: (g?.impressions ?? 0) + (b?.impressions ?? 0),
    googlePosition,
    bingPosition,
    gap: both ? oneDecimal(googlePosition - bingPosition) : null,
    quadrant: both ? quadrantFor(googlePosition, bingPosition) : null,
    page,
  };
}

const byImpressions = <T extends { impressions: number; clicks: number; key: string }>(a: T, b: T) =>
  b.impressions - a.impressions || b.clicks - a.clicks || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * Every query either engine has, most impressions first. From the report's `split` (every query); without
 * it, from the metrics' top queries (the 50 with the most clicks). Text and page come from the top queries
 * where they're there.
 */
export function compareQueries(split: ReportSplit | null | undefined, metrics?: SearchMetricsResponse | null): QueryCompare[] {
  const known = new Map((metrics?.queries ?? []).map((q) => [q.key, q]));
  const rows: QueryCompare[] = [];
  if (split) {
    for (const [key, s] of Object.entries(split.queries)) {
      const top = known.get(key);
      const row = queryRow(key, top?.query ?? key, s.current.google, s.current.bing, top?.page ?? "");
      if (row.google || row.bing) rows.push(row);
    }
  } else {
    for (const q of metrics?.queries ?? []) {
      const row = queryRow(q.key, q.query, q.parts.google, q.parts.bing, q.page);
      if (row.google || row.bing) rows.push(row);
    }
  }
  return rows.sort(byImpressions);
}

/** The `n` queries with the most impressions on both engines together (the dumbbell's rows). */
export const topQueries = (rows: readonly QueryCompare[], n = TOP_QUERIES): QueryCompare[] => [...rows].sort(byImpressions).slice(0, n);

/** Queries both engines rank, for the quadrant chart. */
export const rankedOnBoth = (rows: readonly QueryCompare[]): QueryCompare[] => rows.filter((r) => r.quadrant !== null);

export function quadrantCounts(rows: readonly QueryCompare[]): Record<QuadrantId, number> {
  const out: Record<QuadrantId, number> = { both: 0, bing: 0, google: 0, neither: 0 };
  for (const r of rows) if (r.quadrant) out[r.quadrant]++;
  return out;
}

/* ── pages ───────────────────────────────────────────────────────────────── */

export interface PageCompare {
  key: string;
  page: string;
  google: EnginePart | null;
  bing: EnginePart | null;
  googleClicks: number;
  bingClicks: number;
  clicks: number;
  impressions: number;
  /** Bing's share of the page's clicks, in percent. null when it has none. */
  bingShare: number | null;
  /** Points above (+) or below (−) the site's own Bing share. null without both. */
  lean: number | null;
}

/** The top pages (by clicks, both engines together) with each engine's clicks and the page's lean. */
export function comparePages(pages: readonly MergedPageRow[], siteShare: number | null): PageCompare[] {
  return pages
    .map((p) => {
      const google = has(p.parts.google) ? p.parts.google : null;
      const bing = has(p.parts.bing) ? p.parts.bing : null;
      const googleClicks = google?.clicks ?? 0;
      const bingClicks = bing?.clicks ?? 0;
      const bingShare = shareOf(googleClicks, bingClicks);
      return {
        key: p.key || pageKey(p.page),
        page: p.page,
        google,
        bing,
        googleClicks,
        bingClicks,
        clicks: googleClicks + bingClicks,
        impressions: (google?.impressions ?? 0) + (bing?.impressions ?? 0),
        bingShare,
        lean: bingShare !== null && siteShare !== null ? bingShare - siteShare : null,
      };
    })
    .filter((p) => p.google || p.bing)
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || (a.key < b.key ? -1 : 1));
}

/* ── only on one engine ──────────────────────────────────────────────────── */

export interface OnlyOn {
  queries: { google: QueryCompare[]; bing: QueryCompare[] };
  pages: { google: PageCompare[]; bing: PageCompare[] };
}

/** What one engine shows and the other doesn't, most impressions first. */
export function onlyOn(queries: readonly QueryCompare[], pages: readonly PageCompare[]): OnlyOn {
  const sorted = <T extends { impressions: number; clicks: number; key: string }>(list: T[]) => list.sort(byImpressions);
  return {
    queries: { google: sorted(queries.filter((q) => q.google && !q.bing)), bing: sorted(queries.filter((q) => q.bing && !q.google)) },
    pages: { google: sorted(pages.filter((p) => p.google && !p.bing)), bing: sorted(pages.filter((p) => p.bing && !p.google)) },
  };
}

/* ── what stands out ─────────────────────────────────────────────────────── */

export type SectionId = "totals" | "positions" | "quadrants" | "only" | "pages";

export interface Standout {
  id: "share" | "no_bing_traffic" | "bing_top3" | "google_top3" | "only_bing" | "page_lean" | "growth" | "ctr";
  text: string;
  /** The section it's about, and the rows there (query or page keys). */
  section: SectionId;
  keys: string[];
}

export interface StandoutInput {
  totals: TotalsView;
  queries: readonly QueryCompare[];
  pages: readonly PageCompare[];
}

/** A page needs this many clicks before its Bing share says anything. */
const PAGE_MIN_CLICKS = 20;

/**
 * Up to `max` sentences about what differs between the engines, most telling first. Nothing when Bing
 * isn't there: the page says why instead.
 */
export function standouts({ totals, queries, pages }: StandoutInput, max = 6): Standout[] {
  const g = totals.google;
  const b = totals.bing;
  if (!b) return [];
  const out: Standout[] = [];

  // 1. Bing's share of the clicks, and how it moved.
  if (b.now.clicks === 0 && b.now.impressions === 0) {
    out.push({ id: "no_bing_traffic", text: "Bing hasn't shown the site in its results in the last 28 days, so there is nothing to compare yet.", section: "totals", keys: [] });
  } else if (totals.share.clicks !== null) {
    const total = (g?.now.clicks ?? 0) + b.now.clicks;
    const change = totals.share.change;
    const moved =
      change === null ? "" : Math.abs(change) < 0.05 ? ", the same share as the 28 days before" : `, ${change > 0 ? "up" : "down"} ${Math.abs(change).toFixed(1)} points on the 28 days before`;
    out.push({ id: "share", text: `Bing brought ${fmtInt(b.now.clicks)} of ${fmtInt(total)} search clicks (${fmtPct(totals.share.clicks)})${moved}.`, section: "totals", keys: [] });
  } else if (b.now.impressions > 0) {
    out.push({ id: "share", text: `Bing showed the site ${plural(b.now.impressions, "time")} but sent no clicks in the last 28 days.`, section: "totals", keys: [] });
  }

  // 2 and 3. Page one on one engine and nowhere near it on the other.
  const bingWins = queries.filter((q) => q.bingPosition !== null && q.googlePosition !== null && q.bingPosition <= 3 && q.googlePosition > PAGE_ONE);
  if (bingWins.length) {
    const one = bingWins.length === 1;
    out.push({
      id: "bing_top3",
      text: `${plural(bingWins.length, "query", "queries")} ${one ? "ranks" : "rank"} in Bing's top 3 but below 10 on Google: Bing likes ${one ? "this page" : "these pages"}; check what Google is missing.`,
      section: "quadrants",
      keys: bingWins.map((q) => q.key),
    });
  }
  const googleWins = queries.filter((q) => q.bingPosition !== null && q.googlePosition !== null && q.googlePosition <= 3 && q.bingPosition > PAGE_ONE);
  if (googleWins.length) {
    const one = googleWins.length === 1;
    out.push({
      id: "google_top3",
      text: `${plural(googleWins.length, "query", "queries")} ${one ? "ranks" : "rank"} in Google's top 3 but below 10 on Bing: check that Bing has crawled and indexed ${one ? "its page" : "their pages"}.`,
      section: "quadrants",
      keys: googleWins.map((q) => q.key),
    });
  }

  // 4. Searches only Bing shows the site for.
  const onlyBing = queries.filter((q) => q.bing && !q.google);
  if (onlyBing.length) {
    const impressions = onlyBing.reduce((s, q) => s + (q.bing?.impressions ?? 0), 0);
    const one = onlyBing.length === 1;
    out.push({
      id: "only_bing",
      text: `${plural(onlyBing.length, "search", "searches")} ${one ? "shows" : "show"} the site on Bing but not in Google's data (${plural(impressions, "impression")} on Bing): see whether Google ranks a page for ${one ? "it" : "them"} at all.`,
      section: "only",
      keys: onlyBing.map((q) => q.key),
    });
  }

  // 5. The page that leans to Bing the most.
  const site = totals.share.clicks;
  const leaning = pages
    .filter((p) => p.clicks >= PAGE_MIN_CLICKS && p.bingShare !== null && p.lean !== null && p.lean >= 5 && p.bing)
    .sort((x, y) => (y.lean ?? 0) - (x.lean ?? 0) || y.clicks - x.clicks)[0];
  if (leaning && site !== null) {
    out.push({
      id: "page_lean",
      text: `${pathOf(leaning.page)} gets ${fmtPct(leaning.bingShare!)} of its clicks from Bing, against ${fmtPct(site)} for the whole site.`,
      section: "pages",
      keys: [leaning.key],
    });
  }

  // 6. One engine growing while the other doesn't.
  if (g && g.before.clicks > 0 && b.before.clicks > 0) {
    const gd = g.delta.clicks;
    const bd = b.delta.clicks;
    const opposite = (gd >= 1 && bd <= -1) || (gd <= -1 && bd >= 1);
    if (opposite || Math.abs(bd - gd) >= 10) {
      const verb = (d: number) => (d >= 0 ? "rose" : "fell");
      out.push({
        id: "growth",
        text: `Clicks from Bing ${verb(bd)} ${fmtPct(Math.abs(bd))} on the 28 days before, while Google's ${verb(gd)} ${fmtPct(Math.abs(gd))}.`,
        section: "totals",
        keys: [],
      });
    }
  }

  // 7. Searchers clicking more or less often on one engine.
  if (g && g.now.impressions > 0 && b.now.impressions > 0 && g.now.ctr > 0 && b.now.ctr > 0) {
    const ratio = b.now.ctr / g.now.ctr;
    if (ratio <= 0.8) {
      out.push({
        id: "ctr",
        text: `Bing's click rate is ${fmtRate(b.now.ctr)} against Google's ${fmtRate(g.now.ctr)}: fewer searchers there click the site's results; check how titles and descriptions show on Bing.`,
        section: "totals",
        keys: [],
      });
    } else if (ratio >= 1.25) {
      out.push({
        id: "ctr",
        text: `Bing's click rate is ${fmtRate(b.now.ctr)} against Google's ${fmtRate(g.now.ctr)}: the site's results win more of the clicks there.`,
        section: "totals",
        keys: [],
      });
    }
  }

  return out.slice(0, Math.max(0, max));
}

/* ── one report's worth, for the client PDF ──────────────────────────────── */

export interface EnginesBrief {
  google: { clicks: number; impressions: number } | null;
  bing: { clicks: number; impressions: number };
  /** Bing's share of all search clicks, in percent. */
  bingShare: number | null;
  /** "Google: 28 days to 2 Dec · Bing: 4 weeks to 27 Nov". */
  window: string;
  sentences: string[];
}

/**
 * What the client report says about the two engines: each one's clicks and impressions, Bing's share and
 * a few of the standouts. null when Bing isn't there.
 */
export function enginesBrief(metrics: SearchMetricsResponse, split: ReportSplit | null, sentences = 3): EnginesBrief | null {
  if (!metrics.parts.bing || metrics.bing?.state !== "ok") return null;
  const totals = totalsOf(metrics);
  const queries = compareQueries(split, metrics);
  const pages = comparePages(metrics.pages, totals.share.clicks);
  const said = standouts({ totals, queries, pages }, sentences);
  return {
    google: totals.google ? { clicks: totals.google.now.clicks, impressions: totals.google.now.impressions } : null,
    bing: { clicks: totals.bing!.now.clicks, impressions: totals.bing!.now.impressions },
    bingShare: totals.share.clicks,
    window: [totals.google?.label, totals.bing?.label].filter(Boolean).join(" · "),
    sentences: said.map((s) => s.text),
  };
}
