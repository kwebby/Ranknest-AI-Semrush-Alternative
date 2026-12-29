/**
 * Google Trends "Explore" for a specific keyword, via DataForSEO.
 *
 * The public Trends RSS feed (lib/trends/google-trends.ts) only lists what is trending
 * right now — it can't answer "how is MY keyword trending". That needs the paid
 * /keywords_data/google_trends/explore/live endpoint, which returns two item types in
 * one task: the interest-over-time graph and the top/rising related queries.
 *
 * `time_range` and `date_from`/`date_to` are mutually exclusive upstream, hence the
 * either/or below.
 *
 * Server-only.
 */

import { dfsPost } from "@/lib/dataforseo/client";
import type { TrendGraphPoint, TrendItem } from "./types";

export interface ExploreOptions {
  keyword: string;
  /** DataForSEO location_name; omit for worldwide. */
  locationName?: string;
  /** e.g. "past_day", "past_30_days" — ignored when an explicit date range is given. */
  timeRange?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ExploreResult {
  keyword: string;
  graph: TrendGraphPoint[];
  /** Mean interest over the window (0-100), or null when the graph is missing. */
  average: number | null;
  top: TrendItem[];
  rising: TrendItem[];
}

interface RelatedQuery {
  query?: string;
  value?: string | number | null;
}

interface ExploreItem {
  type?: string;
  data?: { date_to?: string; timestamp?: number; values?: (number | null)[] }[] | { top?: RelatedQuery[]; rising?: RelatedQuery[] };
  averages?: (number | null)[];
}

/**
 * Rising queries come back as a percentage lift ("+450%") or the literal "Breakout";
 * top queries come back as a 0-100 score. Keep the raw string for display and strip it
 * down to a number for sorting.
 */
function toQueryItem(query: RelatedQuery, kind: "top" | "rising", index: number): TrendItem {
  const raw = query.value == null ? "" : String(query.value);
  const numeric = parseInt(raw.replace(/[+,%\s]/g, ""), 10);
  return {
    id: `q-${kind}-${index}`,
    source: "trends",
    title: (query.query ?? "").trim(),
    metric: raw ? (/^breakout$/i.test(raw) ? "Breakout" : kind === "rising" ? `+${raw}` : raw) : null,
    metricValue: Number.isFinite(numeric) ? numeric : null,
  };
}

export async function exploreKeyword(options: ExploreOptions): Promise<ExploreResult> {
  const task: Record<string, unknown> = {
    keywords: [options.keyword],
    language_code: "en",
    item_types: ["google_trends_graph", "google_trends_queries_list"],
  };
  if (options.locationName) task.location_name = options.locationName;
  if (options.dateFrom) task.date_from = options.dateFrom;
  if (options.dateTo) task.date_to = options.dateTo;
  if (!options.dateFrom && !options.dateTo) task.time_range = options.timeRange ?? "past_30_days";

  const result = await dfsPost<{ items?: ExploreItem[] }>("/keywords_data/google_trends/explore/live", task);

  const graph: TrendGraphPoint[] = [];
  let average: number | null = null;
  let top: TrendItem[] = [];
  let rising: TrendItem[] = [];

  for (const item of result.items ?? []) {
    if (item.type === "google_trends_graph" && Array.isArray(item.data)) {
      for (const point of item.data) {
        const value = point.values?.[0];
        // date_to is the end of the bucket — the only date every granularity supplies
        if (typeof value === "number" && point.date_to) {
          graph.push({ date: point.date_to, value, ...(typeof point.timestamp === "number" ? { time: point.timestamp } : {}) });
        }
      }
      average = item.averages?.[0] ?? null;
    }
    if (item.type === "google_trends_queries_list" && item.data && !Array.isArray(item.data)) {
      const data = item.data;
      top = (data.top ?? []).map((q, i) => toQueryItem(q, "top", i)).filter((q) => q.title);
      rising = (data.rising ?? []).map((q, i) => toQueryItem(q, "rising", i)).filter((q) => q.title);
    }
  }

  return { keyword: options.keyword, graph, average, top, rising };
}
