/**
 * Shared Google Search Console domain types.
 *
 * Pure types — safe to import from client or server.
 */

/* ── OAuth / credentials ─────────────────────────────────────────────────── */

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Where the Google client id/secret came from — surfaced in Settings. */
export type CredsSource = "env" | "file" | "none";

/** Persisted Google token set. `expiry` is an absolute epoch-ms timestamp. */
export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expiry: number;
  scope?: string;
  /** Resolved once at connect time so the UI can show which account is linked. */
  email?: string;
}

/* ── Properties ──────────────────────────────────────────────────────────── */

/** A raw entry from webmasters/v3 sites.list. */
export interface SiteEntry {
  siteUrl: string;
  permissionLevel: string;
}

export interface GscProperty {
  siteUrl: string;
  displayName: string;
  /**
   * "App" covers android-app:// properties; "Other" is anything sites.list returns
   * whose shape we do not recognise — most likely a platform property (Instagram,
   * TikTok, X, YouTube), which Search Console has handed out since 2026-07-29 and
   * whose siteUrl shape Google has never documented in the API reference.
   */
  type: "Domain" | "URL prefix" | "App" | "Other";
  /** false for App/Other properties — nothing may fetch or crawl them. See isCrawlable. */
  crawlable: boolean;
  permissionLevel: string;
  demo: boolean;
}

/* ── Search Analytics API ────────────────────────────────────────────────── */

/**
 * `dataState` is documented case-insensitive. "final" (the default when omitted) returns
 * only finalised data; "all" adds fresh rows; "hourly_all" is the one Google says
 * "should be used when grouping by the HOUR API dimension" — note "should", not "must":
 * Google documents no error for HOUR without it, so we always send the pair together.
 */
export type SearchAnalyticsDataState = "all" | "final" | "hourly_all" | "ALL" | "FINAL" | "HOURLY_ALL";

export interface SearchAnalyticsRequest {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  rowLimit?: number;
  /** "web" (default) | "discover" | "googleNews" | "news" | "image" | "video". */
  type?: string;
  dataState?: SearchAnalyticsDataState;
  startRow?: number;
  dimensionFilterGroups?: unknown[];
}

/**
 * The metadata block searchAnalytics.query returns only when dataState is "all" or
 * "hourly_all" AND the range actually contains still-collecting data points.
 *
 * Both spellings are declared because Google's own docs and its wire format disagree:
 * the Search Analytics reference table names the field `first_incomplete_hour`, but the
 * REST JSON actually sends `firstIncompleteHour`. Reading only the documented
 * name silently loses the field, and
 * losing it means presenting hours Google is still collecting as final numbers.
 */
export interface SearchAnalyticsMetadata {
  /** "YYYY-MM-DDThh:mm:ss[+|-]hh:mm" — every hour at or after this may still change. */
  firstIncompleteHour?: string;
  firstIncompleteDate?: string;
  /** The spelling used in Google's reference table; kept as a fallback. */
  first_incomplete_hour?: string;
  first_incomplete_date?: string;
}

/** One hour of Search traffic. Google reports hourly data in America/Los_Angeles. */
export interface HourlyPoint {
  /** The hour key exactly as Google returned it, e.g. "2026-09-07T13:00:00-07:00". */
  key: string;
  /** Absolute instant (ms since epoch) so callers can render it in any time zone. */
  epochMs: number;
  clicks: number;
  impressions: number;
  ctr: number;
  /** null on a filled slot: no impressions means there is no average position to report. */
  position: number | null;
  /** True when we invented this slot to fill a gap — Google omits hours with no data. */
  filled: boolean;
  /** True at or after first_incomplete_hour: still being collected, may change. */
  partial: boolean;
}

export interface HourlyTraffic {
  /**
   * "ok" — we have hourly rows (possibly zero, on a property with no traffic).
   * "unsupported" — Google rejected the HOUR/HOURLY_ALL combination for this property.
   * "not_connected" — no usable Google token.
   * "failed" — anything else; `message` says what.
   */
  status: "ok" | "unsupported" | "not_connected" | "failed";
  points: HourlyPoint[];
  /**
   * Epoch ms of the last hour whose numbers are final. Hours after this are still being
   * collected. Without it a consumer cannot tell Google's publication lag — which shows
   * up as absent rows — from genuine zero-traffic hours.
   */
  completeThrough: number | null;
  /** Echoed so the UI can label the axis honestly rather than implying local time. */
  timeZone: "America/Los_Angeles";
  message?: string;
}

/** A row exactly as the API returns it — every field is optional. */
export interface SearchAnalyticsRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

/* ── Normalised dataset (the 28-day snapshot every report is built from) ─── */

export interface QueryPageRow {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface DailyPoint {
  date: string;
  clicks: number;
  impressions: number;
}

export interface GscDataset {
  current: QueryPageRow[];
  previous: QueryPageRow[];
  daily: DailyPoint[];
  windowDays: number;
  /**
   * Both windows' totals as Search Console reports them for the property (no dimensions): the
   * query×page rows leave out anonymised queries and stop at 25,000 rows, so totalling them
   * undercounts. Absent on older datasets and when Google refused the call.
   */
  totals?: { current: MetricTotals; previous: MetricTotals };
}

export interface StoredDataset {
  siteUrl: string;
  rev: number;
  generatedAt: string;
  demo: boolean;
  dataset: GscDataset;
}

/* ── Metrics (dashboard) ─────────────────────────────────────────────────── */

export interface MetricTotals {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

/** Percentage change vs. the previous window. `position` is already sign-flipped. */
export interface MetricDelta {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface PositionBucket {
  label: string;
  count: number;
}

export interface TopQuery {
  query: string;
  clicks: number;
  impressions: number;
  position: number;
  page: string;
}

export interface DeviceSplit {
  label: string;
  value: number;
}

export interface GscMetrics {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  delta: MetricDelta;
  daily: DailyPoint[];
  positionBuckets: PositionBucket[];
  topQueries: TopQuery[];
  devices: DeviceSplit[];
}

export interface MetricsResponse {
  metrics: GscMetrics;
  generatedAt: string;
  demo: boolean;
  property: { siteUrl: string; displayName: string; baseUrl: string };
}

/* ── Reports ─────────────────────────────────────────────────────────────── */

export type ReportType =
  | "strikers"
  | "get-more-clicks"
  | "search-trends"
  | "cannibalization"
  | "rank-higher";

/** The static "how to fix it" panel rendered under each report. */
export interface ReportGuide {
  title: string;
  bullets: string[];
}

export interface KeywordOpportunity {
  keyword: string;
  position: number;
  currentClicks: number;
  potentialClicks: number;
  uplift: number;
  impressions: number;
  page: string;
}

export interface OpportunityTotals {
  current: number;
  potential: number;
  uplift: number;
}

export interface StrikersReport {
  type: "strikers";
  items: KeywordOpportunity[];
  totals: OpportunityTotals;
  takeaways: string[];
  guide: ReportGuide;
}

export interface GetMoreClicksReport {
  type: "get-more-clicks";
  items: KeywordOpportunity[];
  totals: OpportunityTotals;
  takeaways: string[];
  guide: ReportGuide;
}

export interface TrendRow {
  query: string;
  prevClicks: number;
  currentClicks: number;
  deltaPct: number;
  page: string;
}

export interface SearchTrendsReport {
  type: "search-trends";
  declining: TrendRow[];
  upward: TrendRow[];
  takeaways: string[];
  guide: ReportGuide;
}

export interface CannibalPage {
  url: string;
  position: number;
  clicks: number;
  impressions: number;
}

export interface CannibalGroup {
  keyword: string;
  totalClicks: number;
  pages: CannibalPage[];
}

export interface CannibalizationReport {
  type: "cannibalization";
  groups: CannibalGroup[];
  takeaways: string[];
  guide: ReportGuide;
}

export interface RankHigherItem {
  keyword: string;
  position: number;
  clicks: number;
  impressions: number;
  page: string;
}

export interface RankHigherReport {
  type: "rank-higher";
  items: RankHigherItem[];
  takeaways: string[];
  guide: ReportGuide;
}

export type ReportData =
  | StrikersReport
  | GetMoreClicksReport
  | SearchTrendsReport
  | CannibalizationReport
  | RankHigherReport;

export interface StoredReport {
  siteUrl: string;
  type: ReportType;
  rev: number;
  generatedAt: string;
  demo: boolean;
  data: ReportData;
  summary: string;
}

export interface ReportsOverview {
  generatedAt: string | null;
  demo: boolean;
  reports: { type: ReportType; summary: string; generatedAt: string }[];
}

/* ── Analytics (the full Search Analytics explorer) ──────────────────────── */

export type RangeKey = "7d" | "28d" | "90d" | "180d" | "365d" | "480d";

export interface DateWindow {
  startDate: string;
  endDate: string;
}

export interface RangeWindows {
  cur: DateWindow;
  prev: DateWindow;
  days: number;
}

/** A single-dimension breakdown row (country / device / search appearance). */
export interface DimensionRow {
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface AnalyticsKeyword {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  /** The page that earned the most clicks for this query. */
  page: string;
}

export interface AnalyticsReport {
  range: RangeKey;
  generatedAt: string;
  property: { siteUrl: string; displayName: string };
  window: DateWindow;
  totals: MetricTotals;
  previousTotals: MetricTotals;
  delta: MetricDelta;
  daily: DailyPoint[];
  previousDaily: DailyPoint[];
  countries: DimensionRow[];
  devices: DimensionRow[];
  appearance: DimensionRow[];
  keywords: {
    all: AnalyticsKeyword[];
    topTraffic: AnalyticsKeyword[];
    topRanking: AnalyticsKeyword[];
    emerging: AnalyticsKeyword[];
    zeroClick: AnalyticsKeyword[];
  };
}

/* ── Indexation ──────────────────────────────────────────────────────────── */

export type IndexStatus =
  | "indexed"
  | "crawled-not-indexed"
  | "discovered-not-indexed"
  | "excluded"
  | "error"
  | "unknown";

/** `inspectionResult.indexStatusResult` from the URL Inspection API. */
export interface InspectionResult {
  coverageState?: string;
  verdict?: string;
  robotsTxtState?: string;
  indexingState?: string;
  lastCrawlTime?: string;
  pageFetchState?: string;
  googleCanonical?: string;
  userCanonical?: string;
}

/** What our own fetch of the page saw — the second opinion next to Google's. */
export interface CrawlSnapshot {
  statusCode: number;
  ok: boolean;
  finalUrl: string;
  title: string;
  metaDescription: string;
  h1: string;
  canonical: string;
  robotsMeta: string;
  hasNoindex: boolean;
  wordCount: number;
  excerpt: string;
  error?: string;
}

export interface PageRecommendation {
  whyNotIndexed: string;
  recommendations: string[];
  priority: "high" | "medium" | "low";
  generatedAt: string;
  /** "heuristic" or "<provider>:<model>". */
  model: string;
  /** Set when the AI call failed and the heuristic answer is being shown instead. */
  note?: string;
}

export interface IndexationPage extends InspectionResult {
  url: string;
  inSitemap: boolean;
  impressions: number;
  clicks: number;
  status: IndexStatus;
  inspectedAt?: string;
  crawl?: {
    statusCode: number;
    title: string;
    wordCount: number;
    hasNoindex: boolean;
    canonical: string;
  };
  ai?: PageRecommendation;
}

/** A sitemap entry as webmasters/v3 sitemaps.list returns it. */
export interface SitemapEntry {
  path: string;
  lastSubmitted?: string;
  lastDownloaded?: string;
  isPending?: boolean;
  isSitemapsIndex?: boolean;
  warnings: number;
  errors: number;
  contents: { type: string; submitted: number; indexed: number }[];
}

export interface SitemapSummary {
  path: string;
  submitted: number;
  errors: number;
  warnings: number;
  lastDownloaded?: string;
  isPending?: boolean;
}

export interface IndexationTotals {
  universe: number;
  submitted: number;
  indexed: number;
  notIndexed: number;
  excluded: number;
  errors: number;
  unknown: number;
  inspected: number;
  coveragePct: number;
}

export interface IndexationReport {
  siteUrl: string;
  displayName: string;
  generatedAt: string;
  sitemaps: SitemapSummary[];
  totals: IndexationTotals;
  quota: { usedToday: number; limit: number };
  pages: IndexationPage[];
}

export interface InspectRunResult {
  report: IndexationReport;
  inspected: number;
  quotaExhausted: boolean;
  /** At most 3, each truncated to 200 chars. */
  errors: string[];
}
