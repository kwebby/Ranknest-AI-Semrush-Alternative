/**
 * Keyword Research service — everything /api/keywords/research calls.
 *
 * Four sources, three code paths:
 *   ai            — LLM expands the seed, then DFS prices each keyword against
 *                   AI-assistant search volume
 *   bing / amazon — Labs related_keywords for that engine
 *   google        — keyword_suggestions, topped up with question-only keyword
 *                   ideas (the PAA-style long tail suggestions alone miss)
 *
 * Without DataForSEO credentials all four return the demo report.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import {
  aiKeywordSearchVolume,
  amazonRelatedKeywords,
  bingRelatedKeywords,
  keywordIdeas,
  keywordSuggestions,
  QUESTION_KEYWORD_FILTERS,
} from "./api";
import { expandSeedKeywords } from "./expand";
import {
  buildReport,
  demoReport,
  sortBySeedRelevance,
  toAiRow,
  toRelatedRow,
  toSuggestionRow,
} from "./mappers";
import type { KeywordReport, KeywordRow, KeywordSource } from "./types";

const SOURCES: KeywordSource[] = ["ai", "google", "bing", "amazon"];

export type KeywordResearchOpts = {
  seed: string;
  source?: string;
  locationName?: string;
  languageCode?: string;
  limit?: number;
  /** The AI source: the exact property whose Brand Voice goes to the model. Without one, no brand does. */
  brandSite?: string | null;
};

export async function researchKeywords(opts: KeywordResearchOpts): Promise<KeywordReport> {
  const seed = opts.seed.trim();
  if (!seed) throw new Error("empty_seed");

  const source: KeywordSource = SOURCES.includes(opts.source as KeywordSource)
    ? (opts.source as KeywordSource)
    : "ai";
  const locationName = opts.locationName?.trim() || "United States";
  const languageCode = opts.languageCode?.trim() || "en";
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials())) {
    return demoReport(seed, source, locationName, languageCode, generatedAt);
  }

  if (source === "ai") {
    const expansion = await expandSeedKeywords(seed, 30, opts.brandSite);
    const items = await aiKeywordSearchVolume(expansion.keywords, { locationName, languageCode });
    const rows = sortBySeedRelevance(
      seed,
      items.map((item) => toAiRow(item, seed)),
      (row) => row.aiSearchVolume ?? 0,
    );
    return buildReport({
      seed,
      source,
      locationName,
      languageCode,
      generatedAt,
      rows,
      aiGenerated: expansion.generated,
      note: expansion.note,
    });
  }

  if (source === "bing" || source === "amazon") {
    const limit = opts.limit ?? 1000;
    const items =
      source === "bing"
        ? await bingRelatedKeywords(seed, { locationName, languageCode, limit })
        : await amazonRelatedKeywords(seed, { locationName, languageCode, limit });
    const rows = sortBySeedRelevance(
      seed,
      items.map((item) => toRelatedRow(item, seed)).filter((row): row is KeywordRow => row != null),
      (row) => row.searchVolume ?? 0,
    );
    return buildReport({ seed, source, locationName, languageCode, generatedAt, rows });
  }

  // google: suggestions carry the bulk; question ideas are best-effort extra
  const [suggestions, questions] = await Promise.all([
    keywordSuggestions(seed, { locationName, languageCode, limit: opts.limit ?? 1000 }),
    keywordIdeas([seed], {
      locationName,
      languageCode,
      limit: 200,
      filters: QUESTION_KEYWORD_FILTERS,
    }).catch(() => []),
  ]);

  const seen = new Set<string>();
  const unique = [...suggestions, ...questions].filter((item) => {
    const key = item.keyword.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const rows = sortBySeedRelevance(
    seed,
    unique.map((item) => toSuggestionRow(item, seed)),
    (row) => row.searchVolume ?? 0,
  );
  return buildReport({ seed, source, locationName, languageCode, generatedAt, rows });
}
