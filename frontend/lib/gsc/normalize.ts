/**
 * Turns raw Search Analytics rows (every field optional, dimensions positional in
 * `keys`) into the flat, always-populated shapes the rest of the app works with.
 *
 * CTR is recomputed from clicks/impressions when the API omits it, so downstream
 * math never has to deal with undefined.
 *
 * Pure.
 */

import type { DailyPoint, QueryPageRow, SearchAnalyticsRow } from "./types";

/** Rows queried with dimensions ["query", "page"]. */
export function normalizeQueryPage(rows: SearchAnalyticsRow[] | undefined): QueryPageRow[] {
  return (rows ?? []).map((row) => {
    const [query = "", page = ""] = row.keys ?? [];
    const impressions = row.impressions ?? 0;
    const clicks = row.clicks ?? 0;
    return {
      query,
      page,
      clicks,
      impressions,
      ctr: row.ctr ?? (impressions ? clicks / impressions : 0),
      position: row.position ?? 0,
    };
  });
}

/** Rows queried with dimensions ["date"], sorted oldest → newest. */
export function normalizeDaily(rows: SearchAnalyticsRow[] | undefined): DailyPoint[] {
  return (rows ?? [])
    .map((row) => ({
      date: row.keys?.[0] ?? "",
      clicks: row.clicks ?? 0,
      impressions: row.impressions ?? 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
