/**
 * Grounding (GEO → Query Fan-Out → Grounding): for each keyword × AI platform, which pages the AI
 * read while answering (the pool), which it cited, and where the user's site stands.
 *
 *   Cited                  the answer links to your page
 *   Retrieved, not cited   the AI read your page and cited others: a content / passage problem
 *   Not retrieved          the AI's searches found other pages and none of yours: a ranking
 *                          problem for the searches it ran (its fan-out)
 *   Not known              no pool to judge by: the platform does not say what it read, the check
 *                          is from before the pool was kept, or ChatGPT reported no search results
 *
 * Only ChatGPT (the LLM Scraper's `search_results`, kept as CheckFacts.g) reports a pool. A
 * platform without one is "Not known" unless you are cited — never "Not retrieved".
 *
 * Client-safe: types, labels and the plain-words copy the page shows.
 */

import type { VisPlatform } from "@/lib/geo/visibility/types";

export type GroundingState = "cited" | "retrieved" | "not_retrieved" | "unknown";

/** Why a row is "Not known". */
export type UnknownWhy = "no_pool" | "old_check" | "no_search";

export const GROUNDING_STATES: readonly GroundingState[] = ["cited", "retrieved", "not_retrieved", "unknown"];

export const isGroundingState = (v: unknown): v is GroundingState => typeof v === "string" && (GROUNDING_STATES as readonly string[]).includes(v);

export const GROUNDING_LABEL: Record<GroundingState, string> = {
  cited: "Cited",
  retrieved: "Retrieved, not cited",
  not_retrieved: "Not retrieved",
  unknown: "Not known",
};

/** What each state means, in the user's words (the page's legend and the row detail). */
export const GROUNDING_HELP: Record<GroundingState, string> = {
  cited: "The answer links to your page as a source.",
  retrieved: "The AI read your page while answering, then cited other pages. It found you — what it needed wasn't on your page in a form it could quote. Fix the content: answer the question directly.",
  not_retrieved: "The AI searched, read other pages, and none of yours came up. Fix the ranking: your pages don't show up for the searches the AI ran.",
  unknown: "There is nothing to judge by: only ChatGPT says which pages it read, and only for checks made since this version.",
};

export const UNKNOWN_HELP: Record<UnknownWhy, string> = {
  no_pool: "This platform only says which pages it cited, not which it read.",
  old_check: "Checked before the pages ChatGPT read were kept. Re-check this keyword on ChatGPT to see.",
  no_search: "ChatGPT reported no pages read for this answer.",
};

/** One cited page of a competitor: domain, first position in the answer, first URL. */
export interface CitedInstead {
  d: string;
  p: number;
  u: string;
}

/** The grounding of one answer: where you stand and who was cited. */
export interface Grounding {
  state: GroundingState;
  why: UnknownWhy | null;
  /** Your cited URL (Cited) or retrieved URL (Retrieved, not cited). */
  yourUrl: string | null;
  /** Your first citation position, 1-based. */
  position: number | null;
  /** Your brand or domain is named in the answer's text. */
  mentioned: boolean;
  /** The other domains cited, by position (≤ 5). */
  citedInstead: CitedInstead[];
  /** Distinct domains the answer cited. */
  cited: number;
  /** Distinct pages retrieved; null = not known. */
  pool: number | null;
}

/** A row of the Grounding table: one keyword on one platform, the newest answer for it. */
export interface GroundingRow extends Grounding {
  /** `${platform}:${key}`. */
  id: string;
  /** Folded keyword (lib/geo/visibility/keywords keywordKey). */
  key: string;
  keyword: string;
  platform: VisPlatform;
  /** Search Console impressions of the keyword (the AI Visibility set's), when known. */
  impressions: number | null;
  /** An AI Visibility check, or an answer fetched on the Queries tab ("Get fan-out"). */
  source: "check" | "answer";
  /** The stored FanoutAnswer the row (or its detail) can show in full. */
  answerId: string | null;
  /** When the answer was collected. */
  at: string | null;
}

/** Counts of each state on one platform (the page's summary cards). */
export interface PlatformGrounding {
  platform: VisPlatform;
  cited: number;
  retrieved: number;
  notRetrieved: number;
  unknown: number;
  total: number;
}

export type GroundingSortCol = "keyword" | "platform" | "state" | "impressions" | "cited" | "pool" | "at";

export const GROUNDING_SORT_COLS: readonly GroundingSortCol[] = ["keyword", "platform", "state", "impressions", "cited", "pool", "at"];

export interface GroundingQuery {
  platform?: VisPlatform | "";
  state?: GroundingState | "fixable" | "";
  search?: string;
  sort?: GroundingSortCol;
  dir?: "asc" | "desc";
}

/** A cited source of an answer as the detail lists it, numbered like the answer's highlights. */
export interface SourceRef {
  n: number;
  url: string;
  domain: string;
  title: string | null;
  you: boolean;
}

/** A run of the answer's text: plain, backed by sources `cited`, or a citation marker standing for `cited`. */
export interface Segment {
  text: string;
  cited: number[];
  marker?: boolean;
}

/** One page in the pool vs cited list of the detail. */
export interface PoolEntry {
  domain: string;
  url: string | null;
  /** Its position among the answer's citations; null = read, not cited. */
  position: number | null;
  you: boolean;
}

/** The user's best passage for the keyword in their Knowledge Base (free keyword search). */
export interface KbPassage {
  url: string;
  headingPath: string;
  text: string;
  score: number;
}

/** A full on-demand answer (F1's FanoutAnswer), shown with each cited sentence highlighted. */
export interface GroundedAnswer {
  id: string;
  engine: string;
  model: string | null;
  createdAt: string;
  segments: Segment[];
  sources: SourceRef[];
  /** Sources the API gave no place in the text for (they back the answer as a whole). */
  unplaced: number[];
  clipped: boolean;
  fanOut: string[];
}

/** The row's drawer. */
export interface GroundingDetail {
  row: GroundingRow;
  /** Pool vs cited, you highlighted: the cited pages by position, then the pages read and not cited. */
  pool: PoolEntry[];
  /** True when the platform reported what it read (otherwise only the cited list is real). */
  poolKnown: boolean;
  excerpt: string;
  fanOut: string[];
  answers: GroundedAnswer[];
  /** null = no Knowledge Base for this property; [] = built, nothing matched. */
  passages: KbPassage[] | null;
  /** The competitor page cited first, set beside your passage. */
  topCompetitor: CitedInstead | null;
}
