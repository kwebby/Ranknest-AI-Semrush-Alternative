/**
 * DataForSEO endpoints behind Keyword Research.
 *
 * Google keyword ideas/suggestions come from Labs; Bing and Amazon come from the
 * same Labs "related_keywords" endpoint under a different engine segment; AI
 * search volume comes from the separate ai_optimization product.
 *
 * Server-only.
 */

import { clampLimit, dfsPost, type DfsFilter } from "@/lib/dataforseo/client";
import type {
  RawAiKeywordItem,
  RawKeywordDifficultyItem,
  RawRelatedKeywordItem,
  RawSearchIntentItem,
  RawSuggestionItem,
  SearchIntentResult,
} from "./types";

export type KeywordLocale = {
  locationName: string;
  languageCode: string;
};

/** Monthly search volume inside AI assistants (ChatGPT, Perplexity, …). */
export async function aiKeywordSearchVolume(keywords: string[], locale: KeywordLocale): Promise<RawAiKeywordItem[]> {
  const result = await dfsPost<{ items?: RawAiKeywordItem[] }>(
    "/ai_optimization/ai_keyword_data/keywords_search_volume/live",
    {
      keywords: keywords.slice(0, 1000),
      location_name: locale.locationName,
      language_code: locale.languageCode,
    },
  );
  return result.items ?? [];
}

export async function keywordIdeas(
  keywords: string[],
  opts: KeywordLocale & { limit?: number; filters?: DfsFilter },
): Promise<RawSuggestionItem[]> {
  const result = await dfsPost<{ items?: RawSuggestionItem[] }>("/dataforseo_labs/google/keyword_ideas/live", {
    keywords: keywords.slice(0, 200),
    location_name: opts.locationName,
    language_code: opts.languageCode,
    limit: clampLimit(opts.limit),
    include_serp_info: true,
    order_by: ["keyword_info.search_volume,desc"],
    ...(opts.filters ? { filters: opts.filters } : {}),
  });
  return result.items ?? [];
}

/** Keep only question keywords — used to top up the Google set with PAA-style queries. */
export const QUESTION_KEYWORD_FILTERS: DfsFilter = [
  ["keyword", "regex", "^(how|what|why|which|who|when|where|can|could|do|does|are|is|should|will|whose) "],
];

export async function keywordSuggestions(
  keyword: string,
  opts: KeywordLocale & { limit?: number },
): Promise<RawSuggestionItem[]> {
  const result = await dfsPost<{ items?: RawSuggestionItem[] }>("/dataforseo_labs/google/keyword_suggestions/live", {
    keyword,
    location_name: opts.locationName,
    language_code: opts.languageCode,
    limit: clampLimit(opts.limit, 1000),
    include_serp_info: true,
    order_by: ["keyword_info.search_volume,desc"],
  });
  return result.items ?? [];
}

async function relatedKeywords(
  engine: string,
  keyword: string,
  opts: KeywordLocale & { depth?: number; limit?: number },
): Promise<RawRelatedKeywordItem[]> {
  const result = await dfsPost<{ items?: RawRelatedKeywordItem[] }>(
    `/dataforseo_labs/${engine}/related_keywords/live`,
    {
      keyword,
      location_name: opts.locationName,
      language_code: opts.languageCode,
      depth: opts.depth ?? 3,
      limit: clampLimit(opts.limit, 1000),
    },
  );
  return result.items ?? [];
}

export const bingRelatedKeywords = (keyword: string, opts: KeywordLocale & { depth?: number; limit?: number }) =>
  relatedKeywords("bing", keyword, opts);

export const amazonRelatedKeywords = (keyword: string, opts: KeywordLocale & { depth?: number; limit?: number }) =>
  relatedKeywords("amazon", keyword, opts);

/** keyword (lowercased) → difficulty, for keywords we already have volume for. */
export async function bulkKeywordDifficulty(
  keywords: string[],
  locale: KeywordLocale,
): Promise<Record<string, number | null>> {
  if (!keywords.length) return {};
  const result = await dfsPost<{ items?: RawKeywordDifficultyItem[] }>(
    "/dataforseo_labs/google/bulk_keyword_difficulty/live",
    {
      keywords: keywords.slice(0, 1000),
      location_name: locale.locationName,
      language_code: locale.languageCode,
    },
  );
  const out: Record<string, number | null> = {};
  for (const item of result.items ?? []) {
    if (item?.keyword) out[item.keyword.toLowerCase()] = item.keyword_difficulty ?? null;
  }
  return out;
}

/** keyword (lowercased) → intent label + confidence. Language-scoped, not location-scoped. */
export async function searchIntent(
  keywords: string[],
  locale: { languageCode: string },
): Promise<SearchIntentResult> {
  if (!keywords.length) return {};
  const result = await dfsPost<{ items?: RawSearchIntentItem[] }>("/dataforseo_labs/google/search_intent/live", {
    keywords: keywords.slice(0, 1000),
    language_code: locale.languageCode,
  });
  const out: SearchIntentResult = {};
  for (const item of result.items ?? []) {
    if (!item?.keyword) continue;
    out[item.keyword.toLowerCase()] = {
      label: item.keyword_intent?.label ?? null,
      probability: item.keyword_intent?.probability ?? null,
    };
  }
  return out;
}
