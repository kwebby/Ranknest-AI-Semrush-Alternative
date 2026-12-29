/**
 * GEO (generative-engine optimisation) domain model — AI Visibility, Brand Performance
 * and Prompt Research. Types only, so both the client views and the server services can
 * import it.
 */

export type AiVisPlatformKey = "google" | "chat_gpt";

export interface AiVisSovRow {
  domain: string;
  mentions: number;
  volume: number;
  share: number;
  isYou: boolean;
  rank: number;
}

export interface AiVisTrendPoint {
  date: string;
  volume: number;
}

export interface AiVisPagePrompt {
  question: string;
  volume: number;
}

export interface AiVisTopPage {
  url: string;
  mentions: number;
  volume: number;
  isYou: boolean;
  prompts: AiVisPagePrompt[];
}

export interface AiVisCoMention {
  brand: string;
  mentions: number;
  volume: number;
  isYou: boolean;
}

export interface AiVisPrompt {
  question: string;
  platform: string;
  model: string;
  volume: number;
  cited: boolean;
  citedUrl: string;
  position: number | null;
  sources: number;
}

export interface AiVisMentionKeyword {
  keyword: string;
  platform: string;
  citedUrl: string;
  position: number | null;
  volume: number;
}

export interface AiVisPlatformRow {
  platform: string;
  key: string;
  mentions: number;
  volume: number;
}

export interface AiVisReport {
  domain: string;
  brand: string;
  locationName: string;
  languageCode: string;
  platform: string;
  generatedAt: string;
  demo?: boolean;
  note?: string;
  score: number;
  mentions: number;
  citations: number;
  citedPages: number;
  audience: number;
  sovShare: number;
  rank: number | null;
  trend: AiVisTrendPoint[];
  platforms: AiVisPlatformRow[];
  sov: AiVisSovRow[];
  topPages: AiVisTopPage[];
  coMentions: AiVisCoMention[];
  prompts: AiVisPrompt[];
  mentionKeywords: AiVisMentionKeyword[];
}

export interface AiVisBundle {
  domain: string;
  brand: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  demo?: boolean;
  note?: string;
  /** Some of this report's lookups didn't answer: it holds what the others returned, and may be short. */
  failed?: { calls: number; of: number };
  google: AiVisReport;
  chatgpt: AiVisReport;
  combined: AiVisReport;
}

export interface AiVisCompareRow {
  key: string;
  label: string;
  brand: string;
  score: number;
  mentions: number;
  citations: number;
  audience: number;
  isYou: boolean;
}

export interface AiVisCompare {
  generatedAt: string;
  demo: boolean;
  locationName: string;
  languageCode: string;
  platform: AiVisPlatformKey;
  rows: AiVisCompareRow[];
}

/**
 * Raw DataForSEO shapes the AI Visibility services read. They live here rather than in
 * the service so the (client-safe) report builder can be typed without importing the
 * server-only transport.
 */

/** One `llm_mentions` bucket — a domain, page, or brand entity with its counters. */
export interface MentionRow {
  key: string;
  mentions: number;
  ai_search_volume: number;
}

/** `total` of an aggregated_metrics response, every facet normalised to MentionRow[]. */
export interface MentionAggregates {
  location: MentionRow[];
  platform: MentionRow[];
  sources_domain: MentionRow[];
  search_results_domain: MentionRow[];
  brand_entities_title: MentionRow[];
  brand_entities_category: MentionRow[];
}

/** A top_domains / top_pages response: overall totals plus the ranked rows. */
export interface MentionTopList {
  total: { mentions: number; audience: number };
  rows: MentionRow[];
}

/** One target of a cross_aggregated_metrics response. */
export interface MentionCrossGroup {
  key: string;
  mentions: number;
  volume: number;
  sourcesDomain: MentionRow[];
}

/** A citation inside an `llm_mentions/search` item. */
export interface MentionSource {
  url?: string;
  domain?: string;
  position?: number;
}

/** One answer returned by `llm_mentions/search` — a prompt an assistant was asked. */
export interface MentionSearchItem {
  question?: string;
  answer?: string;
  platform?: string;
  model_name?: string;
  ai_search_volume?: number;
  monthly_searches?: MonthlySearches;
  sources?: MentionSource[];
}

/** monthly_searches is an array on some endpoints and a `YYYY-MM` map on others. */
export type MonthlySearches = { year: number; month: number; search_volume?: number }[] | Record<string, number>;

/** Everything buildAiVisReport needs to turn raw rows into one platform's report. */
export interface AiVisReportInput {
  domain: string;
  brand: string;
  locationName: string;
  languageCode: string;
  platform: AiVisPlatformKey;
  generatedAt: string;
  total: { mentions: number; audience: number };
  sovRows: MentionRow[];
  pageRows: MentionRow[];
  brandRows: MentionRow[];
  platformCounts: Partial<Record<AiVisPlatformKey, { mentions: number; volume: number }>>;
  promptItems: MentionSearchItem[];
  domainItems: MentionSearchItem[];
  kwMonthly: MonthlySearches | null;
}

export type Urgency = "high" | "medium" | "low";
export type DriverSentiment = "positive" | "neutral" | "negative";

export interface BrandPerfCompetitor {
  brand: string;
  sov: number;
  sentiment: number;
  mentions: number;
  isYou: boolean;
}

export interface BrandPerfDriver {
  name: string;
  sentiment: DriverSentiment;
  frequency: number;
  note?: string;
}

export interface BrandPerfHeatmapCell {
  brand: string;
  frequency: number;
}

export interface BrandPerfHeatmapRow {
  driver: string;
  values: BrandPerfHeatmapCell[];
  leader: string;
}

export interface BrandPerfHeatmap {
  brands: string[];
  rows: BrandPerfHeatmapRow[];
}

export interface SentimentSplit {
  positive: number;
  neutral: number;
  negative: number;
}

export interface BrandPerfWebSentiment {
  total: number;
  split: SentimentSplit;
  favorable: number;
  emotions: {
    anger: number;
    happiness: number;
    love: number;
    sadness: number;
    share: number;
    fun: number;
  };
}

export interface BrandPerfPlatformSentiment {
  platform: string;
  favorable: number;
  mentions: number;
}

export interface BrandPerfTrendPoint {
  date: string;
  favorable: number;
  positive: number;
  neutral: number;
  negative: number;
}

export interface BrandPerfTopDomain {
  domain: string;
  count: number;
}

export interface BrandPerfOpportunity {
  title: string;
  detail: string;
  urgency: Urgency;
}

export interface BrandPerfReport {
  domain: string;
  brand: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  demo?: boolean;
  note?: string;
  tier: string;
  sov: number;
  sovRank: number;
  mentions: number;
  citations: number;
  audience: number;
  sentiment: { split: SentimentSplit; score: number; summary: string };
  webSentiment?: BrandPerfWebSentiment | null;
  competitors: BrandPerfCompetitor[];
  drivers: BrandPerfDriver[];
  heatmap: BrandPerfHeatmap;
  strengths: string[];
  weaknesses: string[];
  platformSentiment: BrandPerfPlatformSentiment[];
  trend: BrandPerfTrendPoint[];
  topDomains: BrandPerfTopDomain[];
  opportunities: BrandPerfOpportunity[];
  insight: string;
}

export type PromptIntent = "informational" | "commercial" | "transactional" | "navigational" | "unknown";

export interface PromptCard {
  prompt: string;
  /** The category bucket the card was filed under — mirrored on the card for flat lists. */
  category: string;
  aiSearchVolume: number | null;
  trendPct: number | null;
  /** Monthly AI volume history, oldest first — drives the card sparkline. */
  history: number[];
  intent: PromptIntent;
  intentConfidence: number | null;
  wordCount: number;
  difficulty: number | null;
  /** True when DataForSEO had no SERP data and the difficulty was inferred. */
  difficultyEstimated?: boolean;
}

export interface PromptCategory {
  name: string;
  description?: string;
  count: number;
  totalAiVolume: number;
  avgDifficulty: number | null;
  cards: PromptCard[];
}

export interface PromptResearchTotals {
  prompts: number;
  categories: number;
  totalAiVolume: number;
  avgDifficulty: number | null;
}

export interface PromptResearchReport {
  seed: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  demo?: boolean;
  note?: string;
  totals: PromptResearchTotals;
  categories: PromptCategory[];
}

export interface PromptResearchRequest {
  seed: string;
  locationName: string;
  languageCode: string;
  /** Whose Brand Voice the prompts are written in. null: none. */
  property: string | null;
}
