// Made-up engine answers for the Google vs Bing tests: a SearchMetricsResponse (GET /api/search/metrics
// ?engine=both) and a report split (GET /api/gsc/reports?engine=both), small enough to work out by hand.
import type { EnginePart, EngineSplit, EngineSummary, MergedPageRow, MergedQueryRow, ReportSplit, SearchMetricsResponse } from "@/lib/search/types";

export const part = (clicks: number, impressions: number, position: number | null): EnginePart => ({ clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });

const summary = (engine: "google" | "bing", now: EnginePart, before: EnginePart, deltaClicks: number, label: string): EngineSummary => ({
  engine,
  totals: now,
  previous: before,
  delta: { clicks: deltaClicks, impressions: 0, ctr: 0, position: 0 },
  daily: [],
  positionBuckets: [],
  window: { cur: { startDate: "2026-11-05", endDate: "2026-12-02" }, prev: { startDate: "2026-10-08", endDate: "2026-11-04" } },
  label,
  generatedAt: "2026-12-05T07:00:00.000Z",
});

/** queryKey → [google, bing] parts. */
export type QueryParts = Record<string, [EnginePart | null, EnginePart | null]>;

export function splitOf(queries: QueryParts, pages: Record<string, EngineSplit> = {}): ReportSplit {
  const out: ReportSplit = { queries: {}, pages };
  for (const [key, [google, bing]] of Object.entries(queries)) out.queries[key] = { current: { google, bing }, previous: { google: 0, bing: 0 } };
  return out;
}

export interface MetricsOptions {
  google?: { now: EnginePart; before: EnginePart; delta: number } | null;
  bing?: { now: EnginePart; before: EnginePart; delta: number } | null;
  queries?: MergedQueryRow[];
  pages?: MergedPageRow[];
  state?: "ok" | "not_connected" | "no_site";
}

export function metricsOf(o: MetricsOptions = {}): SearchMetricsResponse {
  const google = o.google === undefined ? { now: part(18420, 642900, 14.2), before: part(16388, 594700, 15.5), delta: 12.4 } : o.google;
  const bing = o.bing === undefined ? { now: part(1320, 64782, 10.6), before: part(1173, 58942, 10.5), delta: 12.5 } : o.bing;
  const state = o.state ?? (bing ? "ok" : "not_connected");
  const clicks = (google?.now.clicks ?? 0) + (bing?.now.clicks ?? 0);
  const impressions = (google?.now.impressions ?? 0) + (bing?.now.impressions ?? 0);
  return {
    engine: "both",
    metrics: {
      clicks,
      impressions,
      ctr: impressions ? clicks / impressions : 0,
      position: 13.9,
      delta: { clicks: 12.4, impressions: 8.3, ctr: 3.8, position: 7.8 },
      daily: [],
      positionBuckets: [],
      topQueries: [],
      devices: [],
    },
    generatedAt: "2026-12-05T07:00:00.000Z",
    demo: false,
    property: { siteUrl: "sc-domain:example.com", displayName: "example.com", baseUrl: "https://example.com/" },
    parts: {
      google: google ? summary("google", google.now, google.before, google.delta, "Google: 28 days to 2 Dec") : null,
      bing: bing && state === "ok" ? summary("bing", bing.now, bing.before, bing.delta, "Bing: 4 weeks to 27 Nov") : null,
    },
    daily: [
      { date: "2026-11-30", clicks: 700, impressions: 23000, google: { clicks: 650, impressions: 21000 }, bing: { clicks: 50, impressions: 2000 } },
      { date: "2026-12-01", clicks: 640, impressions: 22000, google: { clicks: 640, impressions: 22000 }, bing: null },
    ],
    queries: o.queries ?? [],
    pages: o.pages ?? [],
    bing:
      state === "ok"
        ? { state: "ok", message: null, site: "https://example.com/", window: null, generatedAt: "2026-12-05T07:00:00.000Z" }
        : { state, message: "Bing isn't connected.", site: null, window: null, generatedAt: null },
    notes: [],
  };
}

export function pageRow(page: string, key: string, google: EnginePart | null, bing: EnginePart | null): MergedPageRow {
  const clicks = (google?.clicks ?? 0) + (bing?.clicks ?? 0);
  const impressions = (google?.impressions ?? 0) + (bing?.impressions ?? 0);
  return { page, key, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: null, parts: { google, bing } };
}
