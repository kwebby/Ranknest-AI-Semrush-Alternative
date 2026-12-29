/**
 * SERP domain types + the engine list the SERP Analyzer renders as a chip row.
 *
 * `brand` keys into lib/brand-icons so the chip shows the real engine logo; `ai: true`
 * marks the engine that has no logo and falls back to the Sparkles glyph.
 */

import { type BrandKey } from "@/lib/brand-icons";
import type { AiModeAnswer, AiModeDevice } from "./aimode-types";

export type SerpEngineKey =
  | "google"
  | "bing"
  | "yahoo"
  | "baidu"
  | "ai_mode"
  | "youtube"
  | "amazon";

export interface SerpEngine {
  key: SerpEngineKey;
  label: string;
  brand?: BrandKey;
  ai?: boolean;
}

export const SERP_ENGINES: SerpEngine[] = [
  { key: "google", label: "Google", brand: "google" },
  { key: "bing", label: "Bing", brand: "bing" },
  { key: "yahoo", label: "Yahoo", brand: "yahoo" },
  { key: "baidu", label: "Baidu", brand: "baidu" },
  // DataForSEO's /serp/google/ai_mode: Google's AI Mode answer.
  { key: "ai_mode", label: "Google AI Mode", ai: true },
  { key: "youtube", label: "YouTube", brand: "youtube" },
  { key: "amazon", label: "Amazon", brand: "amazon" },
];

export type SerpRowType = "organic" | "video" | "product" | "sponsored" | "reference";

export interface SerpRowExtra {
  /* organic / ai_mode */
  breadcrumb?: string;
  websiteName?: string;
  isFeaturedSnippet?: boolean;
  isVideo?: boolean;
  /* youtube */
  channel?: string;
  channelUrl?: string;
  views?: number | null;
  published?: string;
  duration?: string;
  isShorts?: boolean;
  thumbnail?: string;
  /* amazon */
  price?: number | null;
  currency?: string;
  rating?: number;
  votes?: number;
  asin?: string;
  isAmazonChoice?: boolean;
  boughtPastMonth?: number | null;
  sponsored?: boolean;
  image?: string;
}

export interface SerpRow {
  rank: number;
  type: SerpRowType;
  title: string;
  url: string;
  domain: string;
  description: string;
  extra: SerpRowExtra;
}

export interface SerpReport {
  engine: SerpEngineKey;
  keyword: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  totalResults: number | null;
  features: string[];
  aiSummary?: string;
  rows: SerpRow[];
  demo: boolean;
  /**
   * Google AI Mode's whole answer (its blocks, per-paragraph citations, shopping, ads, follow-ups) —
   * `aiSummary` and the reference rows are kept beside it for everything that read them before.
   * Absent on other engines and on older saved AI Mode runs.
   */
  aiMode?: AiModeAnswer;
  /** Desktop or mobile results (AI Mode only; absent means desktop). */
  device?: AiModeDevice;
  /** USD DataForSEO said this fetch cost, when it said (AI Mode). */
  cost?: number | null;
}

export interface SerpSocialIdea {
  platform: string;
  ideas: string[];
}

export interface SerpAnalysis {
  engine: SerpEngineKey;
  keyword: string;
  intent: string;
  summary: string;
  facts: string[];
  relatedKeywords: string[];
  topicIdeas: string[];
  social: SerpSocialIdea[];
  model: string;
  note?: string;
}

export interface SerpRequest {
  engine: SerpEngineKey;
  keyword: string;
  locationName: string;
  languageCode: string;
  /** AI Mode only. */
  device?: AiModeDevice;
}
