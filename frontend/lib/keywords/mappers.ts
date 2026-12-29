/**
 * Keyword payloads → KeywordRow, plus the report totals and the demo dataset.
 *
 * The one non-obvious piece is sortBySeedRelevance(): search volume alone buries
 * the keywords closest to what the user actually typed, so rows are ordered by
 * seed → phrase-match tier → volume.
 */

import type {
  KeywordIntent,
  KeywordReport,
  KeywordRow,
  KeywordSource,
  RawAiKeywordItem,
  RawMonthlySearch,
  RawMonthlySearches,
  RawRelatedKeywordItem,
  RawSuggestionItem,
} from "./types";

const INTENTS: KeywordIntent[] = ["informational", "navigational", "commercial", "transactional"];

function normalizeIntent(value: unknown): KeywordIntent {
  const intent = String(value ?? "").toLowerCase();
  return (INTENTS as string[]).includes(intent) ? (intent as KeywordIntent) : "unknown";
}

/** Chronological volume series for the sparkline, whichever shape DFS sent. */
function monthlySeries(raw: RawMonthlySearches | undefined): number[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return [...(raw as RawMonthlySearch[])]
      .sort((a, b) => a.year - b.year || a.month - b.month)
      .map((m) => Number(m.search_volume) || 0);
  }
  return Object.entries(raw)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => Number(v) || 0);
}

/** First → last month change, in percent. Null when there's no baseline. */
function trendFromSeries(series: number[]): number | null {
  if (series.length < 2) return null;
  const first = series[0];
  const last = series[series.length - 1];
  return first ? Math.round(((last - first) / first) * 100) : null;
}

export function toAiRow(item: RawAiKeywordItem, seed: string): KeywordRow {
  const history = monthlySeries(item.ai_monthly_searches);
  return {
    keyword: item.keyword,
    isSeed: item.keyword.toLowerCase() === seed.toLowerCase(),
    searchVolume: null,
    aiSearchVolume: item.ai_search_volume ?? null,
    cpc: null,
    competition: null,
    competitionLevel: null,
    difficulty: null,
    intent: "unknown",
    wordCount: item.keyword.trim().split(/\s+/).length,
    trendPct: trendFromSeries(history),
    history,
    serpFeatures: [],
  };
}

export function toSuggestionRow(item: RawSuggestionItem, seed: string): KeywordRow {
  const info = item.keyword_info ?? {};
  return {
    keyword: item.keyword,
    isSeed: item.keyword.toLowerCase() === seed.toLowerCase(),
    searchVolume: info.search_volume ?? null,
    aiSearchVolume: null,
    cpc: info.cpc ?? null,
    competition: info.competition ?? null,
    competitionLevel: info.competition_level ?? null,
    difficulty: item.keyword_properties?.keyword_difficulty ?? null,
    intent: normalizeIntent(item.search_intent_info?.main_intent),
    wordCount: item.keyword_properties?.words_count ?? item.keyword.trim().split(/\s+/).length,
    trendPct: info.search_volume_trend?.monthly ?? null,
    history: monthlySeries(info.monthly_searches),
    serpFeatures: (item.serp_info?.serp_item_types ?? []).filter(Boolean),
  };
}

/** Bing / Amazon related keywords. Returns null for items with no keyword at all. */
export function toRelatedRow(item: RawRelatedKeywordItem, seed: string): KeywordRow | null {
  const data = item.keyword_data;
  if (!data?.keyword) return null;
  const info = data.keyword_info ?? {};
  const history = monthlySeries(info.monthly_searches);
  return {
    keyword: data.keyword,
    isSeed: data.keyword.toLowerCase() === seed.toLowerCase(),
    searchVolume: info.search_volume ?? null,
    aiSearchVolume: null,
    cpc: info.cpc ?? null,
    competition: info.competition ?? null,
    competitionLevel: info.competition_level ?? null,
    difficulty: data.keyword_properties?.keyword_difficulty ?? null,
    intent: normalizeIntent(data.search_intent_info?.main_intent),
    wordCount: data.keyword_properties?.words_count ?? data.keyword.trim().split(/\s+/).length,
    trendPct: info.search_volume_trend?.monthly ?? trendFromSeries(history),
    history,
    serpFeatures: [],
  };
}

/**
 * Seed first, then by how tightly the keyword matches the seed phrase
 * (exact > prefix > contains-as-word > substring), then by volume.
 */
export function sortBySeedRelevance(
  seed: string,
  rows: KeywordRow[],
  volumeOf: (row: KeywordRow) => number,
): KeywordRow[] {
  const needle = seed.trim().toLowerCase();
  const tier = (row: KeywordRow): number => {
    const k = row.keyword.toLowerCase();
    if (k === needle) return 4;
    if (k.startsWith(needle + " ")) return 3;
    if (k.includes(" " + needle) || k.includes(needle + " ")) return 2;
    return Number(k.includes(needle));
  };
  return [...rows].sort(
    (a, b) => Number(b.isSeed) - Number(a.isSeed) || tier(b) - tier(a) || volumeOf(b) - volumeOf(a),
  );
}

export type ReportInput = {
  seed: string;
  source: KeywordSource;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  rows: KeywordRow[];
  aiGenerated?: number;
  note?: string;
  demo?: boolean;
};

export function buildReport(input: ReportInput): KeywordReport {
  const { rows, source } = input;
  // the AI source has no classic volume, so total against the right column
  const totalVolume = rows.reduce(
    (sum, row) => sum + ((source === "ai" ? row.aiSearchVolume : row.searchVolume) ?? 0),
    0,
  );
  const difficulties = rows.map((r) => r.difficulty).filter((d): d is number => d != null);

  return {
    seed: input.seed,
    source,
    locationName: input.locationName,
    languageCode: input.languageCode,
    generatedAt: input.generatedAt,
    aiGenerated: input.aiGenerated,
    note: input.note,
    demo: !!input.demo,
    rows,
    totals: {
      count: rows.length,
      totalVolume,
      avgDifficulty: difficulties.length
        ? Math.round(difficulties.reduce((a, b) => a + b, 0) / difficulties.length)
        : null,
    },
  };
}

/** Modifiers used to fabricate a plausible long-tail set for the demo report. */
const DEMO_MODIFIERS = [
  "",
  "best",
  "cheap",
  "near me",
  "for beginners",
  "vs",
  "online",
  "reviews",
  "how to use",
  "alternatives",
  "free",
  "pricing",
  "for small business",
  "examples",
  "tutorial",
  "benefits",
  "comparison",
  "tools",
  "software",
  "guide",
  "tips",
  "checklist",
  "template",
  "services",
  "agency",
  "course",
  "for ecommerce",
  "2026",
  "trends",
  "strategy",
  "automation",
];

export const DEMO_NOTE =
  "Demo data — add your Keyword & SERP Data credentials in Settings → API Keys to run live keyword research.";

export function demoReport(
  seed: string,
  source: KeywordSource,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): KeywordReport {
  const base = seed.trim() || "seo software";

  const rows: KeywordRow[] = DEMO_MODIFIERS.map((modifier, i) => {
    const keyword = modifier
      ? modifier === "vs"
        ? `${base} vs competitors`
        : `${modifier === "best" || modifier === "cheap" ? `${modifier} ${base}` : `${base} ${modifier}`}`
      : base;
    const volume = Math.round(12_000 / (i + 1)) + ((137 * i) % 400);
    const history = Array.from({ length: 12 }, (_, m) =>
      Math.max(0, Math.round(volume * (0.7 + 0.5 * Math.sin((m + i) / 2)))),
    );
    // only ad-backed engines report cpc/competition
    const paidEngine = source === "google" || source === "bing";

    return {
      keyword,
      isSeed: i === 0,
      searchVolume: source !== "ai" ? volume : null,
      aiSearchVolume: source === "ai" ? Math.round(volume / 8) : null,
      cpc: paidEngine ? Math.round((0.3 + (i % 7) * 0.4) * 100) / 100 : null,
      competition: paidEngine ? Math.round(((i % 10) / 10) * 100) / 100 : null,
      competitionLevel: paidEngine ? ["LOW", "MEDIUM", "HIGH"][i % 3] : null,
      difficulty: source === "google" ? 10 + ((7 * i) % 80) : null,
      intent: source === "google" ? INTENTS[i % INTENTS.length] : "unknown",
      wordCount: keyword.trim().split(/\s+/).length,
      trendPct: history.length ? Math.round(((history[11] - history[0]) / (history[0] || 1)) * 100) : 0,
      history,
      serpFeatures:
        source === "google"
          ? [
              "organic",
              "people_also_ask",
              "popular_products",
              ...(i % 3 === 0 ? ["ai_overview"] : []),
              ...(i % 4 === 0 ? ["video"] : []),
              ...(i % 5 === 0 ? ["local_pack"] : []),
            ]
          : [],
    };
  });

  return buildReport({
    seed: base,
    source,
    locationName,
    languageCode,
    generatedAt,
    rows,
    aiGenerated: source === "ai" ? rows.length - 1 : undefined,
    note: DEMO_NOTE,
    demo: true,
  });
}
