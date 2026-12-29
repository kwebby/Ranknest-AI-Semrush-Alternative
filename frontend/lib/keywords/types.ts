/**
 * Shapes for Keyword Research: raw DataForSEO Labs payloads (Raw*) and the
 * normalised rows the UI renders.
 *
 * One row type covers all four sources — Google Ads style volume, AI-engine
 * volume, Bing and Amazon — with the fields a source can't supply left null.
 */

/** Where the keyword set comes from. "ai" = LLM expansion + AI search volume. */
export type KeywordSource = "ai" | "google" | "bing" | "amazon";

export type KeywordIntent = "informational" | "navigational" | "commercial" | "transactional" | "unknown";

export type KeywordRow = {
  keyword: string;
  isSeed: boolean;
  /** Classic search volume — null on the "ai" source. */
  searchVolume: number | null;
  /** AI-engine search volume — null on every other source. */
  aiSearchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  competitionLevel: string | null;
  difficulty: number | null;
  intent: KeywordIntent;
  wordCount: number;
  trendPct: number | null;
  history: number[];
  serpFeatures: string[];
};

export type KeywordReport = {
  seed: string;
  source: KeywordSource;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  /** How many keywords the LLM invented (ai source only). */
  aiGenerated?: number;
  note?: string;
  demo: boolean;
  rows: KeywordRow[];
  totals: {
    count: number;
    totalVolume: number;
    avgDifficulty: number | null;
  };
};

/* ------------------------------------------------------------------ */
/* Raw DataForSEO payloads                                             */
/* ------------------------------------------------------------------ */

export type RawMonthlySearch = { year: number; month: number; search_volume?: number };

/** monthly_searches is an array on some endpoints and a keyed object on others. */
export type RawMonthlySearches = RawMonthlySearch[] | Record<string, number>;

export type RawAiKeywordItem = {
  keyword: string;
  ai_search_volume?: number;
  ai_monthly_searches?: RawMonthlySearches;
};

export type RawKeywordInfo = {
  search_volume?: number;
  cpc?: number;
  competition?: number;
  competition_level?: string;
  monthly_searches?: RawMonthlySearches;
  search_volume_trend?: { monthly?: number };
};

export type RawKeywordProperties = {
  keyword_difficulty?: number;
  words_count?: number;
};

export type RawSuggestionItem = {
  keyword: string;
  keyword_info?: RawKeywordInfo;
  keyword_properties?: RawKeywordProperties;
  search_intent_info?: { main_intent?: string };
  serp_info?: { serp_item_types?: string[] };
};

/** related_keywords wraps the same payload one level deeper. */
export type RawRelatedKeywordItem = {
  keyword_data?: {
    keyword?: string;
    keyword_info?: RawKeywordInfo;
    keyword_properties?: RawKeywordProperties;
    search_intent_info?: { main_intent?: string };
  };
};

export type RawKeywordDifficultyItem = {
  keyword?: string;
  keyword_difficulty?: number;
};

export type RawSearchIntentItem = {
  keyword?: string;
  keyword_intent?: { label?: string; probability?: number };
};

export type SearchIntentResult = Record<string, { label: string | null; probability: number | null }>;
