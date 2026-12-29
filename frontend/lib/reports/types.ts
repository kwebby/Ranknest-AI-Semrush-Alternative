import type { RangeKey } from "@/lib/gsc/types";
import type { BrandKey } from "@/lib/brand-icons";

/**
 * Types the report *screens* need on top of the Search Console domain types in
 * lib/gsc/types.ts: the per-report copy, the flattened table row every report
 * renders through, and the GA4 response shapes the traffic reports read.
 */

export interface ReportMeta {
  title: string;
  tagline: string;
  criteria: string;
}

export type TrendDirection = "declining" | "upward";

/**
 * A report's rows flattened for the shared DataTable. Each report contributes a
 * different key set (cannibalization is exploded one row per competing page), so
 * every field is optional and the column helpers read them by key.
 */
export interface ReportRow {
  keyword?: string;
  query?: string;
  page?: string;
  position?: number;
  clicks?: number;
  impressions?: number;
  currentClicks?: number;
  potentialClicks?: number;
  uplift?: number;
  prevClicks?: number;
  deltaPct?: number;
  trend?: TrendDirection;
}

/* ------------------------------------------------------- GA4 (Analytics) --- */

export interface GaChannelRow {
  channel: string;
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
}

/**
 * Who called this source an AI assistant: GA4's own ai-assistant medium (live since
 * 2026-05-13), RanknestAI's referrer classifier, or both. Absent on older cached
 * reports.
 */
export type AiDetection = "google" | "ranknest" | "both" | "unknown";

export interface GaSourceRow {
  source: string;
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
  /** Resolved from the raw source string so the row can show a logo. */
  brand?: BrandKey | null;
  /** AI rows only. */
  detection?: AiDetection;
}

export interface GaAiClassification {
  /** false when the GA4 medium call failed — not the same as "Google saw nothing". */
  googleLabelQueried: boolean;
  googleLabelSeen: boolean;
  googleSessions: number;
  /** False when the landing-page table was built from RanknestAI's pattern alone. */
  googlePagesQueried?: boolean;
}

export interface GaPageRow {
  page: string;
  total: number;
  sources: { source: string; sessions: number }[];
}

export interface GaTotals {
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
  screenPageViews: number;
}

/** Percentage change vs. the previous window. */
export interface GaDelta {
  sessions: number;
  totalUsers: number;
  engagementRate: number;
  keyEvents: number;
}

export interface GaDailyPoint {
  date: string;
  sessions: number;
  users: number;
}

export type GaFailureReason =
  | "no_property"
  | "not_connected"
  | "no_scope"
  | "api_disabled"
  | "error";

export interface GaReportOk {
  ok: true;
  gaProperty: { property: string; displayName: string };
  range: RangeKey;
  generatedAt: string;
  totals: GaTotals;
  delta: GaDelta;
  daily: GaDailyPoint[];
  channels: GaChannelRow[];
  social: GaSourceRow[];
  ai: GaSourceRow[];
  /** Absent on older cached reports — treat as unknown, not false. */
  aiClassification?: GaAiClassification;
  referrals: GaSourceRow[];
  aiPages: GaPageRow[];
  socialPages: GaPageRow[];
  referralPages: GaPageRow[];
}

export interface GaReportError {
  ok: false;
  reason: GaFailureReason;
  message: string;
}

/** GET /api/ga/report */
export type GaReport = GaReportOk | GaReportError;

/* --------------------------------------------------------------- overview --- */

export interface TrafficBuckets {
  total: number;
  organic: number;
  direct: number;
  referral: number;
  social: number;
  ai: number;
  paid: number;
  other: number;
}

/** GET /api/overview — Search Console totals + GA4 channel mix in one payload. */
export interface OverviewData {
  range: RangeKey;
  generatedAt: string;
  property: { siteUrl: string; displayName: string };
  search: {
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
    deltaClicks: number;
    deltaImpressions: number;
  } | null;
  ga: GaReport;
  buckets: TrafficBuckets | null;
  totalDelta: number | null;
}
