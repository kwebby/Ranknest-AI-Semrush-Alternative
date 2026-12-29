/**
 * Catalog entries for the "geox" tool family — AI visibility compare, AI Responses side by side, Brand Performance.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../geox.ts.
 *
 * What spends, as on the GEO pages: the compare, the five assistants (Google AI Mode is a SERP call) and the Brand Performance run
 * are DataForSEO calls (Brand Performance also the user's AI model), each asked first; reading the
 * last saved Brand Performance report is free.
 */

import type { ToolMeta } from "../types";
import { GOOGLE_AI_MODE_PRICE, usd } from "@/lib/dataforseo/prices";

export const GEOX_META: ToolMeta[] = [
  {
    name: "ai_visibility_compare",
    label: "Compare AI visibility",
    description:
      "AI visibility of the property (or domain) vs up to 4 competitors (domains, or brand names for multi-word brands) on one platform, google_ai (default) or chatgpt: each one's visibility score, mentions, citations, share of voice and AI audience, plus the top prompts where competitors appear and the user is neither named nor cited. location/language apply to Google AI; ChatGPT data is US English only. 1 DataForSEO call plus 1 per competitor; the user is asked first. Not saved (the page keeps no History for compares).",
    group: "geo",
    icon: "GitCompareArrows",
    navHref: "/geo/ai-visibility/mentions",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "ai_responses",
    label: "AI Responses",
    description:
      `Ask ChatGPT, Gemini, Claude, Perplexity and Google AI Mode (google_ai_mode) one prompt (≤ 500 characters) side by side, as the AI Responses page does: each answer, its sources, and whether it names or cites the user's brand/domain. providers (default all five), web_search (default true), models per provider; location / language / device for Google AI Mode only (a language it doesn't support is refused, nothing spent). One DataForSEO call per assistant (AI Mode ${usd(GOOGLE_AI_MODE_PRICE.live)}); asked first. Saved to the page's History; the same prompt within a day is free unless refresh.`,
    group: "geo",
    icon: "MessageSquareText",
    navHref: "/geo/ai-responses",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "brand_performance_start",
    label: "Run Brand Performance",
    description:
      "Start a Brand Performance analysis of this property's brand: AI share of voice vs up to 4 competitors (found automatically when none are given), sentiment, drivers, strengths and weaknesses, per-platform and web sentiment, opportunities. location/language (default United States / en). About 15 DataForSEO calls, plus three calls to the user's AI model when one is set up; the user is asked first. Takes minutes: returns a jobId for job_wait (kind brandperf); brand_performance_report reads the result.",
    group: "geo",
    icon: "Gauge",
    navHref: "/geo/brand-performance",
    propertyScoped: true,
    cost: "dataforseo",
    long: true,
    companions: ["job_wait", "brand_performance_report"],
  },
  {
    name: "brand_performance_report",
    label: "Brand Performance report",
    description:
      "Read this property's last saved Brand Performance report, free: share of voice vs competitors, sentiment score and split, drivers, strengths and weaknesses, per-platform and web sentiment, the sentiment trend, cited domains and opportunities, with the date it was saved. When none is saved, brand_performance_start runs one (asked first).",
    group: "geo",
    icon: "BarChart3",
    navHref: "/geo/brand-performance",
    propertyScoped: true,
  },
];
