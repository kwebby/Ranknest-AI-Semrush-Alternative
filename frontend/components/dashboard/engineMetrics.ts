/**
 * Performance with Bing, or with Google and Bing together (the Google / Bing / Both switch): which
 * route each engine reads, and the page's numbers from GET /api/search/metrics. Google keeps exactly
 * the page it always had (/api/gsc/metrics, through lib/gsc/hooks' useGscMetrics); Bing and Both read
 * the engine route, whose merged numbers lib/search/merge works out (CTR from the sums, position
 * weighted by impressions, never an average of two). Pure, so it's tested on its own
 * (components/dashboard/__tests__/engineMetrics.test.ts).
 */

import type { DailyPoint, TopQuery } from "@/lib/gsc/types";
import type { Engine } from "@/lib/search/engine";
import type { EngineDay, EngineSummary, MergedQueryRow, SearchMetricsResponse } from "@/lib/search/types";

/** The route a Performance view reads: Google's own for Google, the engine route for Bing and Both. */
export function metricsUrl(engine: Engine, site: string): string {
  const property = encodeURIComponent(site);
  return engine === "google" ? `/api/gsc/metrics?property=${property}` : `/api/search/metrics?property=${property}&engine=${engine}`;
}

export type TileKey = "clicks" | "impressions" | "ctr" | "position";

export interface EngineTile {
  key: TileKey;
  label: string;
  /** The view's number: merged for Both, Bing's for Bing. */
  value: number;
  text: string;
  delta: number;
  lowerIsBetter: boolean;
  /** Each engine's own number (null: that engine isn't in it). Left out for Bing alone. */
  split: { google: number | null; bing: number | null } | null;
  /** How to write a part ("18,420", "2.87%", "14.2"). */
  format: (n: number) => string;
  /** Whether the two parts add up to the whole (a share bar makes sense). */
  adds: boolean;
  /** Each engine's change, for the hover: "Google up 12.4% · Bing up 12.5%". */
  deltaWords: string | null;
}

const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;
const pos = (n: number) => n.toFixed(1);

function moved(delta: number, lowerIsBetter: boolean): string {
  if (!Number.isFinite(delta)) return "no change";
  if (Math.abs(delta) < 0.05) return "no change";
  const word = lowerIsBetter ? (delta > 0 ? "improved" : "worsened") : delta > 0 ? "up" : "down";
  return `${word} ${Math.abs(delta).toFixed(1)}%`;
}

function partDeltas(g: EngineSummary | null, b: EngineSummary | null, key: TileKey, lowerIsBetter: boolean): string | null {
  const parts = [g ? `Google ${moved(g.delta[key], lowerIsBetter)}` : null, b ? `Bing ${moved(b.delta[key], lowerIsBetter)}` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The four headline tiles for Bing or Both. */
export function engineTiles(data: SearchMetricsResponse): EngineTile[] {
  const m = data.metrics;
  const g = data.parts.google;
  const b = data.parts.bing;
  const both = data.engine === "both";
  const split = (read: (s: EngineSummary) => number | null) => (both ? { google: g ? read(g) : null, bing: b ? read(b) : null } : null);
  // Bing alone: Bing's own position (the merged metrics carry the same, rounded the same way).
  const position = !both && b?.totals.position != null ? b.totals.position : m.position;
  return [
    { key: "clicks", label: "Total Clicks", value: m.clicks, text: whole(m.clicks), delta: m.delta.clicks, lowerIsBetter: false, split: split((s) => s.totals.clicks), format: whole, adds: true, deltaWords: both ? partDeltas(g, b, "clicks", false) : null },
    { key: "impressions", label: "Impressions", value: m.impressions, text: whole(m.impressions), delta: m.delta.impressions, lowerIsBetter: false, split: split((s) => s.totals.impressions), format: whole, adds: true, deltaWords: both ? partDeltas(g, b, "impressions", false) : null },
    { key: "ctr", label: "Average CTR", value: m.ctr, text: pct(m.ctr), delta: m.delta.ctr, lowerIsBetter: false, split: split((s) => s.totals.ctr), format: pct, adds: false, deltaWords: both ? partDeltas(g, b, "ctr", false) : null },
    { key: "position", label: "Avg Position", value: position, text: pos(position), delta: m.delta.position, lowerIsBetter: true, split: split((s) => s.totals.position), format: pos, adds: false, deltaWords: both ? partDeltas(g, b, "position", true) : null },
  ];
}

/** The merged top queries as the opportunity map takes them (a query with no position is left off). */
export function asTopQueries(rows: readonly MergedQueryRow[]): TopQuery[] {
  return rows.filter((r) => r.position !== null && r.position > 0).map((r) => ({ query: r.query, clicks: r.clicks, impressions: r.impressions, position: r.position!, page: r.page }));
}

/** The merged days as the calendar and the day table take them. */
export const asDaily = (days: readonly EngineDay[]): DailyPoint[] => days.map((d) => ({ date: d.date, clicks: d.clicks, impressions: d.impressions }));

/** Each engine's clicks (or impressions) per day, for the stacked and the share charts. */
export const engineDayPoints = (days: readonly EngineDay[], measure: "clicks" | "impressions"): { date: string; google: number | null; bing: number | null }[] =>
  days.map((d) => ({ date: d.date, google: d.google ? d.google[measure] : null, bing: d.bing ? d.bing[measure] : null }));

/** Whether Bing is in a Both answer, and if not, why (the page shows the state inline). */
export const bingMissing = (data: SearchMetricsResponse): boolean => data.engine === "both" && (!data.bing || data.bing.state !== "ok");
