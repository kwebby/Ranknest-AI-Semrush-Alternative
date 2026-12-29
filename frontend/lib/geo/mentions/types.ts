/**
 * The vocabulary of AI Visibility → Mentions: saved reports, and the rows of "Get every mention"
 * (DataForSEO's LLM Mentions search_mentions, top_mentioned_brands, historical). Client-safe.
 */

import type { AiVisBundle } from "@/lib/geo/types";

/** Reports kept per domain + brand + market, per Brain. */
export const REPORTS_KEPT = 12;

/** One saved AI mentions database report, as the picker and the Overview's headline show it. */
export interface SavedReportInfo {
  id: string;
  at: string;
  /** Its history key: domain::brand::location::language. */
  key: string;
  brand: string;
  locationName: string;
  languageCode: string;
  mentions: number;
  citations: number;
  citedPages: number;
  audience: number;
  prompts: number;
  /** It found nothing: never the report a page opens, and never kept over one with something in it. */
  empty: boolean;
  /** Against the previous report of this domain that found something; null when this is the first. */
  change: { mentions: number; citations: number; since: string; sameLookup: boolean; brand: string; locationName: string } | null;
  byChat: boolean;
  /** Filed under another property's Brain (the same domain looked up while that one was selected). */
  otherBrain: boolean;
}

/** "Get every mention" rows kept per Brain + target. A row is up to about 30 KB, most far less. */
export const MENTION_ROWS_KEPT = 5000;

/**
 * The local mentions database, per Brain + target: what the app's own checks and searches found
 * (aivis_mentions), oldest-seen dropped first past this. The mentions database's rows, heavier, have
 * their own MENTION_ROWS_KEPT. The page states both, and says so when any were dropped.
 */
export const LOCAL_ROWS_KEPT = 100_000;

/** Where a mention was seen. A row can have several. */
export type MentionOrigin = "check" | "fanout" | "responses" | "ai_mode" | "database";

/** aivis_mentions.origins is a bit mask: one pass over a row's platforms ORs them (bit_or), with no array to unnest. */
export const ORIGIN_BIT: Record<Exclude<MentionOrigin, "database">, number> = { check: 1, fanout: 2, responses: 4, ai_mode: 8 };

/** What the Source column says. */
export const ORIGIN_LABEL: Record<MentionOrigin, string> = {
  check: "Found by your keyword check",
  fanout: "Get fan-out",
  responses: "AI Responses",
  ai_mode: "SERP AI Mode",
  database: "AI mentions database",
};

/** A row's origins from its mask and whether the database's side has it. */
export function originsOf(mask: number, database: boolean): MentionOrigin[] {
  const out = (Object.keys(ORIGIN_BIT) as (keyof typeof ORIGIN_BIT)[]).filter((k) => (mask & ORIGIN_BIT[k]) !== 0) as MentionOrigin[];
  return database ? [...out, "database"] : out;
}

/** The numbers that make a report a report. All zero with no prompts: the lookup found nothing. */
export const hasContent = (r: { mentions?: number; citations?: number; citedPages?: number; audience?: number; prompts?: number }): boolean =>
  (Number(r.mentions) || 0) + (Number(r.citations) || 0) + (Number(r.citedPages) || 0) + (Number(r.audience) || 0) > 0 || (Number(r.prompts) || 0) > 0;

/** The same for a whole bundle: a filed report that found nothing would take over the page. */
export function bundleHasContent(b: Pick<AiVisBundle, "combined" | "google" | "chatgpt">): boolean {
  const prompts = (b.combined?.prompts?.length ?? 0) + (b.google?.prompts?.length ?? 0) + (b.chatgpt?.prompts?.length ?? 0);
  return hasContent({ mentions: b.combined?.mentions, citations: b.combined?.citations, citedPages: b.combined?.citedPages, audience: b.combined?.audience, prompts });
}

/** The database's two platforms, as DataForSEO names them. */
export type MentionPlatform = "google" | "chat_gpt";

export const MENTION_PLATFORM_LABEL: Record<MentionPlatform, string> = {
  google: "Google AI Overviews",
  chat_gpt: "ChatGPT",
};

/** A source the answer cited (`sources`) or a page ChatGPT read (`search_results`), clipped. */
export interface MentionSource {
  url: string;
  domain: string;
  title: string;
  rank: number | null;
  /** Source snippet / result description: text from the web, rendered as text. */
  text: string;
  /** The user's own domain. */
  you: boolean;
}

export interface MentionBrandEntity {
  title: string;
  category: string;
  rank: number | null;
}

export interface MonthlySearch {
  year: number;
  month: number;
  volume: number;
}

/** One row of search_mentions as it is stored: DataForSEO's fields, clipped, with the user's place in it. */
export interface MentionRecord {
  /** Folded question: the same key AI Visibility's keyword checks use. */
  fkey: string;
  question: string;
  platform: MentionPlatform;
  model: string;
  locationCode: number;
  languageCode: string;
  aiSearchVolume: number | null;
  monthly: MonthlySearch[];
  firstResponseAt: string | null;
  lastResponseAt: string | null;
  webSearch: boolean | null;
  /** Your cited URL and its rank among the sources; null when a source of yours is not among them. */
  citedUrl: string | null;
  citedRank: number | null;
  /** Your brand is named in the answer or among its brand entities. */
  named: boolean;
  /** ChatGPT read a page of yours (`search_results`) whether or not it cited it. */
  read: boolean;
  sources: MentionSource[];
  searchResults: MentionSource[];
  brandEntities: MentionBrandEntity[];
  fanOut: string[];
  answer: string;
  /** Around your mention in the answer (≤ 300 characters): what the table shows and the search box reads. */
  excerpt: string;
}

/** One brand of top_mentioned_brands: who AI names in the answers that name or cite the user. */
export interface NamedBrand {
  brand: string;
  mentions: number;
  aiSearchVolume: number;
  you: boolean;
}

/** One month of historical. */
export interface MentionMonth {
  year: number;
  month: number;
  mentions: number;
  aiSearchVolume: number;
}

/** What one "Get every mention" run did and what DataForSEO really charged for it. */
export interface MentionRunInfo {
  id: string;
  at: string;
  brand: string;
  locationName: string;
  languageCode: string;
  platforms: MentionPlatform[];
  rowsAsked: number;
  rowsGot: number;
  /** New questions this run added (the rest were already stored and were refreshed). */
  rowsNew: number;
  /** What the card said, at most. */
  price: number;
  /** The sum of the `cost` DataForSEO returned for each call. */
  cost: number;
  /** How many rows match in DataForSEO's database, per platform and search. */
  matched: { platform: MentionPlatform; search: "domain" | "brand"; total: number; got: number }[];
  failed: string[];
  capped: number;
  /** DataForSEO answered and charged, but the rows could not be saved here: said plainly, with the cost. */
  unsaved?: string;
}

/** The newest run's extras: brands named with you, mentions per month. */
export interface MentionExtras {
  /** With the brand they were fetched for, which need not be what the Brand box says now. */
  brands: { rows: NamedBrand[]; at: string; brand: string } | null;
  history: { platform: MentionPlatform; months: MentionMonth[]; at: string; brand: string }[];
}
