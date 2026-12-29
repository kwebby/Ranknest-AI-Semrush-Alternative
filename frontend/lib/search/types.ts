/**
 * What the engine-aware routes answer: GET /api/search/metrics (the Performance page) and
 * GET /api/gsc/reports with engine=bing|both. Every merged number keeps its per-engine parts, so a
 * page can always show which part is Google and which is Bing (logo + name + number).
 *
 * Pure types: client-safe.
 */

import type { BingState, BingWindow } from "@/lib/bing/types";
import type { DailyPoint, DateWindow, GscMetrics, MetricDelta, PositionBucket, ReportType, StoredReport } from "@/lib/gsc/types";
import type { Engine, SingleEngine } from "./engine";

/** One engine's share of a number. `position` is null when that engine has none for it. */
export interface EnginePart {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
}

/** The two parts of one row or total. null: that engine has nothing for it, or isn't in this view. */
export interface EngineSplit {
  google: EnginePart | null;
  bing: EnginePart | null;
}

/** One engine's headline for the window, beside the merged one. */
export interface EngineSummary {
  engine: SingleEngine;
  totals: EnginePart;
  previous: EnginePart;
  delta: MetricDelta;
  daily: DailyPoint[];
  positionBuckets: PositionBucket[];
  window: { cur: DateWindow; prev: DateWindow };
  /** "Google: 28 days to 2 Dec", "Bing: 4 weeks to 29 Nov". */
  label: string;
  generatedAt: string;
}

/** One day, with each engine's part (null when that engine has no number for the day). */
export interface EngineDay {
  date: string;
  clicks: number;
  impressions: number;
  google: { clicks: number; impressions: number } | null;
  bing: { clicks: number; impressions: number } | null;
}

export interface MergedQueryRow {
  /** As Google writes it when Google has it, else as Bing does. */
  query: string;
  /** queryKey(query): what both engines' rows were matched on. */
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  /** The page that earns it the most clicks ("" when no engine says). */
  page: string;
  parts: EngineSplit;
  previous: { clicks: number; impressions: number; google: number | null; bing: number | null };
}

export interface MergedPageRow {
  page: string;
  /** pageKey(page). */
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  parts: EngineSplit;
}

/** Bing's side of an engine view: whether it's there, and if not, why. */
export interface BingSide {
  state: BingState;
  /** In words, for the page ("Bing isn't connected. Add your key in Settings → API keys."). null when ok. */
  message: string | null;
  site: string | null;
  window: BingWindow | null;
  generatedAt: string | null;
}

export interface SearchNote {
  id: string;
  text: string;
}

/** GET /api/search/metrics?property=&engine=. */
export interface SearchMetricsResponse {
  engine: Engine;
  /**
   * The engine's headline in /api/gsc/metrics' shape. For engine=google it is exactly what
   * /api/gsc/metrics answers. For bing and both, `devices` is empty: Bing has no device split.
   */
  metrics: GscMetrics;
  generatedAt: string;
  demo: boolean;
  property: { siteUrl: string; displayName: string; baseUrl: string };
  /** Each engine's own headline. null for an engine outside this view, or Bing when it isn't there. */
  parts: { google: EngineSummary | null; bing: EngineSummary | null };
  /** The current window, day by day, with each engine's part. */
  daily: EngineDay[];
  /** Top queries and pages (up to 50 each), most clicks first, with each engine's part. */
  queries: MergedQueryRow[];
  pages: MergedPageRow[];
  /** null for engine=google. */
  bing: BingSide | null;
  notes: SearchNote[];
}

/** A report row's parts, keyed by queryKey (and queryPageKey for a cannibalization page). */
export interface ReportSplit {
  queries: Record<string, { current: EngineSplit; previous: { google: number; bing: number } }>;
  pages: Record<string, EngineSplit>;
}

/**
 * GET /api/gsc/reports?type=&engine=bing|both. engine=google (or none) is the plain StoredReport,
 * byte for byte as before. The report itself is buildReport run unchanged on the engine's dataset.
 */
export interface EngineReport extends StoredReport {
  engine: Exclude<Engine, "google">;
  split: ReportSplit;
  bing: BingSide;
  notes: SearchNote[];
}

export interface EngineReportsOverview {
  engine: Exclude<Engine, "google">;
  generatedAt: string | null;
  demo: boolean;
  reports: { type: ReportType; summary: string; generatedAt: string }[];
  bing: BingSide;
  /** What the page must say above the list: "Only Google is shown …" when Both has no Bing, Bing served out of date … */
  notes?: SearchNote[];
}
