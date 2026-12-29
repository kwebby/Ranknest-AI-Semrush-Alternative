/**
 * Bing Webmaster Tools types: what the API sends (the *Wire types, after lib/bing/client unwraps `d`
 * and drops `__type`), what the app keeps (BingSnapshot, cached once a day per property), and what the
 * routes answer (BingStatus, BingMetricsResponse, AiPerformance).
 *
 * Pure types: client-safe.
 */

import type { DateWindow, MetricDelta, PositionBucket } from "@/lib/gsc/types";

/* ── the wire: what Bing sends ─────────────────────────────── */

export interface BingSiteWire {
  Url: string;
  IsVerified: boolean;
  AuthenticationCode?: string;
  DnsVerificationCode?: string;
}

/** GetQueryStats, GetPageStats (the page URL is in `Query`), GetQueryPageStats. Weekly. */
export interface BingQueryStatsWire {
  Query: string;
  Date: string;
  Clicks: number;
  Impressions: number;
  /** -1 when there were no clicks. */
  AvgClickPosition: number;
  AvgImpressionPosition: number;
}

/** GetRankAndTrafficStats. Daily, every vertical (Web, Chat, News …). */
export interface BingTrafficWire {
  Date: string;
  Clicks: number;
  Impressions: number;
}

export interface BingCrawlStatsWire {
  Date: string;
  AllOtherCodes: number;
  BlockedByRobotsTxt: number;
  Code2xx: number;
  Code301: number;
  Code302: number;
  Code4xx: number;
  Code5xx: number;
  ConnectionTimeout: number;
  ContainsMalware: number;
  CrawledPages: number;
  CrawlErrors: number;
  DnsFailures: number;
  InIndex: number;
  InLinks: number;
}

export interface BingCrawlIssueWire {
  Url: string;
  HttpCode: number;
  InLinks: number;
  /** Flags: see CRAWL_ISSUE_FLAGS in lib/bing/issues. */
  Issues: number;
}

export interface BingLinkCountsWire {
  Links: { Count: number; Url: string }[];
  TotalPages: number;
}

export interface BingFeedWire {
  Url: string;
  Type: string;
  Status: string;
  Compressed: boolean;
  FileSize: number;
  UrlCount: number;
  LastCrawled: string;
  Submitted: string;
}

export interface BingQuotaWire {
  DailyQuota: number;
  MonthlyQuota: number;
}

/* ── what the app keeps ─────────────────────────────────────────────────── */

/** One day of the site's totals (all verticals, Chat included). `date` is Bing's own calendar day. */
export interface BingDay {
  date: string;
  clicks: number;
  impressions: number;
}

/**
 * One weekly row: a query (GetQueryStats), a page (GetPageStats) or a query's page (GetQueryPageStats).
 * Positions are Bing's integers as sent, NOT yet scaled (BING_POSITION_SCALE); null when Bing has none.
 */
export interface BingWeekRow {
  /** The week's date as Bing sends it (whether it starts or ends the week is unverified). */
  date: string;
  /** The query text, or the page URL. */
  key: string;
  clicks: number;
  impressions: number;
  clickPosition: number | null;
  impressionPosition: number | null;
}

/** The weekly page rows of one of the top queries. */
export interface BingQueryPages {
  query: string;
  rows: BingWeekRow[];
}

export interface BingCrawlDay {
  date: string;
  crawled: number;
  inIndex: number;
  inLinks: number;
  errors: number;
  blockedByRobots: number;
  code2xx: number;
  code301: number;
  code302: number;
  code4xx: number;
  code5xx: number;
  timeouts: number;
  dnsFailures: number;
  malware: number;
  otherCodes: number;
}

export interface BingCrawlIssue {
  url: string;
  httpCode: number;
  inLinks: number;
  flags: number;
  /** The flags in words ("Not found (4xx)", "Blocked by robots.txt" …). */
  issues: string[];
}

export interface BingLinks {
  /** How many pages of results Bing has (each page lists some of the site's URLs with links). */
  totalPages: number;
  /** The first page: the site's URLs and how many links point at each. */
  pages: { url: string; count: number }[];
}

export interface BingSitemap {
  url: string;
  type: string;
  status: string;
  urlCount: number;
  fileSize: number;
  compressed: boolean;
  lastCrawled: string | null;
  submitted: string | null;
}

/** What's left to submit today and this month (GetUrlSubmissionQuota). */
export interface BingQuota {
  daily: number;
  monthly: number;
}

/**
 * How fetching the top queries' pages went: they come after the rest, one request at a time.
 *   partial   some were read before a call failed or Bing throttled: those are kept, the rest
 *             (`queryPagesMissing`) are fetched again after `queryPagesRetryAt`
 *   failed    none could be read: fetched again after `queryPagesRetryAt` too
 */
export type QueryPagesState = "ready" | "loading" | "partial" | "failed";

/** Everything fetched for one property's Bing site, kept for a day (lib/bing/store). */
export interface BingSnapshot {
  version: 1;
  /** The Search Console property it's for (the one picked in the sidebar). */
  siteUrl: string;
  /** The Bing site that matched it. */
  bingSite: string;
  rev: number;
  generatedAt: string;
  daily: BingDay[];
  queries: BingWeekRow[];
  pages: BingWeekRow[];
  /** The top 25 queries' pages, or null while they're still being fetched (or failed). */
  queryPages: BingQueryPages[] | null;
  queryPagesState: QueryPagesState;
  /** partial or failed: the top queries whose pages are still missing. */
  queryPagesMissing?: string[];
  /** partial or failed: when the missing pages are fetched again (after Bing's throttle hour, or an hour). */
  queryPagesRetryAt?: string;
  /**
   * Set only on a snapshot served out of date because Bing couldn't be reached or was throttling (never
   * saved): the page says "showing Bing data from <date>".
   */
  servedStale?: { reason: "failed" | "throttled" };
  crawl: BingCrawlDay[];
  crawlIssues: BingCrawlIssue[];
  links: BingLinks | null;
  sitemaps: BingSitemap[];
  quota: BingQuota | null;
  /** Parts Bing refused or that failed (the rest is still shown): "crawl", "crawlIssues" … */
  failed: string[];
}

/* ── errors and states ──────────────────────────────────────────────────── */

/**
 *   not_connected   no Bing key is saved
 *   bad_key         Bing says the key isn't valid (InvalidApiKey) or the user is blocked/unknown
 *   no_site         the key works, but no Bing site matches the property
 *   no_permission   Bing refused this site (NotAuthorized, NotAllowed)
 *   throttled       Bing is limiting requests (ThrottleUser, ThrottleHost): try again in an hour
 *   failed          anything else (Bing down, an unexpected answer)
 */
export type BingState = "ok" | "not_connected" | "bad_key" | "no_site" | "no_permission" | "throttled" | "failed";
export type BingProblemKind = Exclude<BingState, "ok" | "no_site" | "not_connected">;

/** Why a Search Console property has (or hasn't) a Bing site. */
export type BingMatchReason = "matched" | "no_property" | "not_in_bing" | "not_verified" | "not_a_website";

export interface BingSiteInfo {
  url: string;
  verified: boolean;
}

export interface BingMatch {
  site: string | null;
  reason: BingMatchReason;
  /**
   * true: the site matched is only a folder of the property (Bing has http://example.com/blog/, the
   * property is all of example.com), so the page can say "Bing has only /blog/ of this site".
   */
  partial?: boolean;
  /** In words, for the page: "example.com matches the property you picked". */
  message: string;
}

/** GET /api/bing/status and POST /api/bing/test. Never carries the key. */
export interface BingStatus {
  /** A key is saved. */
  configured: boolean;
  /** true: Bing accepted the key; false: it refused it; null: not checked (no key, or Bing couldn't be asked). */
  keyValid: boolean | null;
  state: BingState;
  /** Why it isn't "ok", in words. null when it is. */
  message: string | null;
  sites: BingSiteInfo[];
  /** The Search Console property the match is for (null when none was named and the account has none). */
  property: string | null;
  match: BingMatch | null;
  checkedAt: string;
  /** "2 sites found · example.com matches the property you picked". */
  summary: string;
}

/* ── GET /api/bing/metrics ──────────────────────────────────────────────── */

export interface BingTotals {
  clicks: number;
  impressions: number;
  ctr: number;
  /** Impression-weighted over the top query rows (Bing has no site-level position), scaled. null without rows. */
  position: number | null;
  /** Click-weighted over the top query rows, skipping -1. null without clicks. */
  clickPosition: number | null;
}

export interface BingWindow {
  cur: DateWindow;
  prev: DateWindow;
  /** The weekly buckets whose date falls inside each window. */
  weeks: { cur: string[]; prev: string[] };
  /** Days Bing has totals for inside each window (fewer than 28 near the edge of its history). */
  days: { cur: number; prev: number };
  /** "Bing: 4 weeks to 29 Nov". */
  label: string;
}

/** One week of the top query rows, added up. */
export interface BingWeek {
  date: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
}

export interface BingPagePart {
  page: string;
  clicks: number;
  impressions: number;
  position: number | null;
}

export interface BingQueryRow {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  clickPosition: number | null;
  previous: { clicks: number; impressions: number; position: number | null };
  /** Its pages in the window, most clicks first: only for the top 25 queries, null for the rest. */
  pages: BingPagePart[] | null;
}

export interface BingPageRow {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  clickPosition: number | null;
  previous: { clicks: number; impressions: number; position: number | null };
}

/** Something the page must say beside the numbers ("Bing's query rows are weekly" …). */
export interface BingNote {
  id: "weekly" | "chat" | "position_scale" | "query_pages" | "partial_window" | "prefix_property" | "failed_parts" | "stale" | "partial_site";
  text: string;
}

export interface BingMetricsResponse {
  state: "ok";
  property: { siteUrl: string; displayName: string; baseUrl: string };
  bingSite: string;
  generatedAt: string;
  rev: number;
  window: BingWindow;
  totals: BingTotals;
  previous: BingTotals;
  /** Percentage change, as Search Console's (position sign flipped: up is better). */
  delta: MetricDelta;
  /** Every day Bing has (16 months, at least 180 days), oldest first. */
  daily: BingDay[];
  /** The top query rows, week by week, oldest first. */
  weekly: BingWeek[];
  /** The current window's top queries, most clicks first (up to 100). */
  topQueries: BingQueryRow[];
  topPages: BingPageRow[];
  positionBuckets: PositionBucket[];
  crawl: { days: BingCrawlDay[]; latest: BingCrawlDay | null };
  crawlIssues: BingCrawlIssue[];
  links: BingLinks | null;
  sitemaps: BingSitemap[];
  quota: BingQuota | null;
  aiPerformance: AiPerformance | null;
  queryPages: QueryPagesState;
  /** partial or failed: the top queries whose pages Bing hasn't given yet (fetched again later). */
  queryPagesMissing?: string[];
  /** The numbers are from an older snapshot: Bing couldn't be reached ("failed") or was throttling. */
  stale?: { reason: "failed" | "throttled"; since: string };
  notes: BingNote[];
  failed: string[];
}

/** What a Bing route answers instead of data: a state the page shows, never a 500. */
export interface BingStateAnswer {
  state: Exclude<BingState, "ok">;
  /** The same as `state`, for code that reads gsc-style `error`. */
  error: string;
  message: string;
  /** For no_site: the Bing sites the key has, and why none matched. */
  sites?: BingSiteInfo[];
  match?: BingMatch;
}

/* ── POST /api/bing/submit ──────────────────────────────────────────────── */

export const MAX_SUBMIT_URLS = 500;

export interface BingSubmitResult {
  ok: true;
  bingSite: string;
  sent: string[];
  /** What's left after this batch. */
  quota: BingQuota | null;
}

/* ── AI Performance (Copilot citations), imported from Bing's CSV exports ── */

export type AiKind = "overview" | "pages" | "queries";
export const AI_KINDS: readonly AiKind[] = ["overview", "pages", "queries"];
export const AI_KIND_LABEL: Record<AiKind, string> = { overview: "Citations by day", pages: "Cited pages", queries: "Grounding queries" };

export interface AiOverviewRow {
  date: string;
  citations: number;
  citedPages: number;
}

export interface AiPageRow {
  page: string;
  citations: number;
}

export interface AiQueryRow {
  query: string;
  intent: string;
  topic: string;
  citations: number;
  /** 0–1: the site's share of every citation shown for the query. null when the file had none. */
  share: number | null;
}

interface AiImportBase {
  importedAt: string;
  fileName: string;
  /** The days it covers: from the dates for the overview, or as the user gave them. null = unknown. */
  range: DateWindow | null;
  rowCount: number;
}
export interface AiOverviewImport extends AiImportBase {
  kind: "overview";
  rows: AiOverviewRow[];
}
export interface AiPagesImport extends AiImportBase {
  kind: "pages";
  rows: AiPageRow[];
}
/** How a file's Citation Share column was read: "12.5%"/"12.5" as percent, "0.125" as a fraction. */
export type ShareUnit = "percent" | "fraction";

export interface AiQueriesImport extends AiImportBase {
  kind: "queries";
  rows: AiQueryRow[];
  /** How its Citation Share column was read (decided for the whole column). null: it had none. Absent in older imports. */
  shareUnit?: ShareUnit | null;
}
export type AiImport = AiOverviewImport | AiPagesImport | AiQueriesImport;

export interface AiBreakdown {
  name: string;
  citations: number;
  queries: number;
}

/** GET /api/bing/ai-performance, and `aiPerformance` in the metrics. */
export interface AiPerformance {
  siteUrl: string;
  overview: AiOverviewImport | null;
  pages: AiPagesImport | null;
  queries: AiQueriesImport | null;
  summary: {
    /** Sum of the overview's days, else of the pages file. null with neither. */
    citations: number | null;
    /** The overview's average cited pages per day. */
    avgCitedPages: number | null;
    days: number;
    pages: number;
    queries: number;
    intents: AiBreakdown[];
    topics: AiBreakdown[];
  };
}

/** One file of an import: what it was taken as, or why it was refused. */
export type AiFileResult =
  | {
      fileName: string;
      ok: true;
      kind: AiKind;
      rows: number;
      range: DateWindow | null;
      /** Grounding queries: how Citation Share was read, for "Citation share read as percent". */
      shareUnit?: ShareUnit | null;
      /** In words, what to know about this file ("Citation share read as percent"). */
      note?: string;
    }
  | {
      fileName: string;
      /** false: refused, or (with `replacedBy`) read but not kept, because a later file of the same kind in this upload replaced it. */
      ok: false;
      message: string;
      kind?: AiKind;
      /** The later file of the same kind that was kept instead. */
      replacedBy?: string;
    };
