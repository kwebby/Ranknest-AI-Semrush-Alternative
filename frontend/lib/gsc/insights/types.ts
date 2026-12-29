/**
 * Dashboard AI Insights — the contract between the insights engine (lib/gsc/insights,
 * /api/insights) and the dashboard ticker (components/dashboard). Client-safe: types only.
 *
 * Every number is worked out from Search Console data the app already stores, comparing the last
 * 28 days with the 28 before, for the property selected in the header. The AI only writes the one
 * line under a card (`line`) and the "research more" suggestion, from those numbers; with no AI
 * configured the cards still work and `line` is a plain sentence.
 */

export type InsightKind =
  | "declining" //      the query that lost the most clicks
  | "increasing" //     the query that gained the most clicks
  | "new_keyword" //    a query absent from the previous window, ranked by impressions
  | "new_page" //       a page Google started showing, absent from the previous window
  | "not_indexed" //    new or updated pages on the site (first seen / a trusted sitemap lastmod ≤ 14 days) that Google does not index
  | "research"; //      the next investigation the AI suggests — hands a prompt to AI chat

/** Why a keyword moved, worked out from the numbers (no AI). */
export type MoveCause = "ranking" | "demand" | "ctr" | "mixed";

export interface InsightChange {
  /** The metric the change is about. Position is "lower is better" (sparklines invert it). */
  metric: "clicks" | "impressions" | "position" | "pages";
  from: number | null;
  to: number;
  /** Ready to show, with sign and arrow words: "79 → 6 clicks", "pos 3.1 → 7.4", "first seen 2 Oct". */
  text: string;
}

export interface InsightCard {
  kind: InsightKind;
  /**
   * The query, the page path, or for not_indexed the newest URL; for research the suggestion. A
   * not_indexed card with change.to 0 is a notice that the sitemaps were read in part (subject
   * "Sitemaps read in part"), shown where the card would otherwise be missing.
   */
  subject: string;
  change?: InsightChange;
  cause?: MoveCause;
  /** Daily values over the 56 days (prev + current window), oldest first; omitted when not tracked yet. */
  series?: number[];
  seriesMetric?: "clicks" | "impressions" | "position" | "count";
  /** How many more items of this kind there are beyond the featured one ("+ 80 more"). */
  more?: number;
  /** One short line under the card: AI-written from the numbers, or a plain sentence. */
  line?: string;
  /** In-app page with the full list (e.g. /reports/search-trends, /reports/indexation). */
  href?: string;
  /** The prompt "Ask AI" puts in the dashboard prompt box (cards quoted as data, with the property). */
  askPrompt: string;
  /** not_indexed only: Google's coverage state for the newest URL, when it was inspected. */
  coverageState?: string;
  /** Added by the engine (additive): the full URL behind a page `subject` (new_page, not_indexed). */
  url?: string;
  /** Added by the engine (additive): the page a query card is attributed to (most clicks), as a full URL. */
  page?: string;
  /** Added by the engine (additive): new_keyword / new_page — the first day it had impressions (YYYY-MM-DD). */
  firstSeen?: string;
  /**
   * Added by the engine (additive): the top items of this kind, the featured one first (at most 3),
   * for a ticker that cycles and for the AI tools. Each carries its own change and sparkline.
   */
  top?: InsightItem[];
}

/** One of a card's top items (InsightCard.top). Same meaning as the card's own fields. */
export interface InsightItem {
  subject: string;
  change: InsightChange;
  cause?: MoveCause;
  series?: number[];
  url?: string;
  page?: string;
  firstSeen?: string;
}

/** Where a running recompute is (additive): cards first, then sparklines, then indexation, then the AI lines. */
export type InsightsStage = "dataset" | "cards" | "series" | "indexation" | "narration";

/**
 * GET /api/insights?property=<id> answers at once from the stored row (stale-while-revalidate)
 * and starts a recompute in the background when Search Console has a newer day.
 *   ready         cards are current
 *   computing     nothing stored yet; poll GET /api/insights/status?property=
 *   stale         showing the stored cards while a recompute runs (poll status)
 *   no_property   no property selected
 *   not_connected Search Console isn't connected (show the connect action)
 *   demo          demo data — the ticker is hidden
 *   error         the last recompute failed (cards may still be the previous ones)
 */
export type InsightsStatus = "ready" | "computing" | "stale" | "no_property" | "not_connected" | "demo" | "error";

export interface InsightsResponse {
  status: InsightsStatus;
  property: string | null;
  /** Last day of Search Console data the cards are built from (YYYY-MM-DD) — always shown. */
  dataThrough: string | null;
  computedAt: string | null;
  cards: InsightCard[];
  /** Plain words for `error` / `not_connected`. */
  message?: string;
  /** Added by the engine (additive): while `computing` / `stale`, how far the recompute has got. */
  stage?: InsightsStage;
}
