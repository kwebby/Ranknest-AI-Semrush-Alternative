/**
 * AI Responses — the shared vocabulary of the "ask several assistants the same prompt"
 * tool: which providers exist, how each is branded, and the sample answer/analysis the
 * page renders before any credentials are configured.
 *
 * Five answers: ChatGPT, Gemini, Claude and Perplexity through DataForSEO's LLM responses
 * (LLM_PROVIDERS: one model each, picked from DataForSEO's list), and Google AI Mode, which is a
 * SERP call (lib/serp/aimode, $0.004 Live), not an LLM: it has no model to pick, but it does have a
 * market (country, language) and a device, and only some languages work.
 *
 * Client-safe on purpose (no server imports): the routes validate `provider` against
 * PROVIDERS here, and the view paints its cards from the same metadata.
 *
 * FALLBACK_MODELS is what the model picker shows when DataForSEO's own model list can't
 * be fetched — the ids are the ones DFS accepts, so a demo pick still works verbatim
 * once credentials are added.
 */

import type { BrandKey } from "@/lib/brand-icons";
import { llmAnswerRange, type LlmAnswerProvider } from "@/lib/dataforseo/prices";

/**
 * What one answer from `provider`'s `model` is estimated to cost, before the call — the shared price
 * table's range for that model's family (lib/dataforseo/prices llmAnswerRange): an Opus web-search
 * answer is ~$0.55 in DataForSEO's own docs sample, so no single flat figure is honest. Without a
 * model, the provider's cheapest family (the one the app picks by default, lib/geo/visibility/models).
 * `label`: the family ("Claude Opus", "GPT mini"), or the model's own name when the table does not know it.
 */
export function answerEstimate(provider: string, model?: string | null): { low: number; high: number; label: string } {
  const p = (["claude", "perplexity", "chat_gpt", "gemini"] as const).includes(provider as LlmAnswerProvider) ? (provider as LlmAnswerProvider) : "chat_gpt";
  const r = llmAnswerRange(p, model);
  return { low: r.low, high: r.high, label: p === "perplexity" && !/perplexity/i.test(r.tier) ? `Perplexity ${r.tier}` : r.tier };
}

export type ProviderId = "chat_gpt" | "gemini" | "claude" | "perplexity" | "ai_mode";

/** Every provider the tool can query, in display order. Also the route's allow-list. */
export const PROVIDERS: ProviderId[] = ["chat_gpt", "gemini", "claude", "perplexity", "ai_mode"];

/** The four asked through DataForSEO's LLM responses (a model each). Google AI Mode is not one of them. */
export const LLM_PROVIDERS: ProviderId[] = ["chat_gpt", "gemini", "claude", "perplexity"];

/** Google AI Mode: a SERP call with a market and a device, not an LLM with a model. */
export const isAiModeProvider = (id: string): boolean => id === "ai_mode";

/** The one "model" Google AI Mode has, as its picker and its answer name it. */
export const AI_MODE_MODEL = "Google AI Mode";

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  maker: string;
  icon: BrandKey;
  accent: string;
  tint: string;
  tintDark: string;
}

const PROVIDER_META: ProviderMeta[] = [
  {
    id: "chat_gpt",
    label: "ChatGPT",
    maker: "OpenAI",
    icon: "chatgpt",
    accent: "#10a37f",
    tint: "#f0faf6",
    tintDark: "rgba(16,163,127,0.08)",
  },
  {
    id: "gemini",
    label: "Gemini",
    maker: "Google",
    icon: "gemini",
    accent: "#1a73e8",
    tint: "#eff5fe",
    tintDark: "rgba(26,115,232,0.10)",
  },
  {
    id: "claude",
    label: "Claude",
    maker: "Anthropic",
    icon: "claude",
    accent: "#d97757",
    tint: "#fdf4f0",
    tintDark: "rgba(217,119,87,0.10)",
  },
  {
    id: "perplexity",
    label: "Perplexity",
    maker: "Perplexity",
    icon: "perplexity",
    accent: "#20808d",
    tint: "#eef7f8",
    tintDark: "rgba(32,128,141,0.10)",
  },
  {
    id: "ai_mode",
    label: "Google AI Mode",
    maker: "Google Search",
    icon: "google",
    accent: "#8430ce",
    tint: "#f6effd",
    tintDark: "rgba(132,48,206,0.10)",
  },
];

const PROVIDER_BY_ID = Object.fromEntries(PROVIDER_META.map((p) => [p.id, p])) as Record<string, ProviderMeta>;

/** Branding for a provider; falls back to ChatGPT's so callers never see undefined. */
export function providerMeta(id: string): ProviderMeta {
  return PROVIDER_BY_ID[id] ?? PROVIDER_META[0];
}

export type Sentiment = "positive" | "neutral" | "negative";

const SENTIMENTS: string[] = ["positive", "neutral", "negative"];

/** Model-supplied sentiment, defaulting to neutral for anything unrecognised. */
export function normalizeSentiment(value: unknown): Sentiment {
  const label = String(value ?? "").toLowerCase();
  return (SENTIMENTS.includes(label) ? label : "neutral") as Sentiment;
}

export interface AiModel {
  name: string;
  reasoning: boolean;
  webSearch: boolean;
  taskPost: boolean;
}

/** Model list used when DataForSEO's own /models endpoint is unavailable. */
export function fallbackModels(provider: ProviderId): AiModel[] {
  const model = (name: string, reasoning = false, webSearch = true): AiModel => ({
    name,
    reasoning,
    webSearch,
    taskPost: false,
  });
  switch (provider) {
    case "chat_gpt":
      return [model("gpt-5"), model("gpt-4o"), model("gpt-4o-mini"), model("o3-mini", true)];
    case "gemini":
      return [model("gemini-2.5-pro", true), model("gemini-2.5-flash", true), model("gemini-2.0-flash")];
    case "claude":
      return [model("claude-sonnet-4-0", true), model("claude-opus-4-0", true), model("claude-3-5-haiku-latest")];
    case "perplexity":
      return [model("sonar"), model("sonar-pro"), model("sonar-reasoning-pro", true)];
    case "ai_mode":
      return [model(AI_MODE_MODEL)];
  }
}

export interface AiSource {
  title: string;
  url: string;
}

export interface AiAnswer {
  provider: string;
  model: string;
  answer: string;
  reasoning: string | null;
  sources: AiSource[];
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  webSearch: boolean;
  cost: number | null;
  datetime: string | null;
  /** Sub-queries the model fanned out to while searching. */
  fanOut: string[];
  /* Google AI Mode only (absent on the other four, and on older saved runs) */
  /** The same search on google.com. */
  checkUrl?: string;
  /** Google's follow-up suggestions, as the queries they search for. */
  followUps?: string[];
  /** Ads inside the answer — paid placements, never counted as citations. */
  ads?: { title: string; url: string; domain: string; websiteName: string }[];
  /** "United States · en · desktop": where and how it was asked. */
  market?: string;
}

/** The sample answer shown when DataForSEO credentials are missing. */
export function demoAnswer(provider: string, prompt: string, model: string): AiAnswer {
  const topic = prompt.trim() || "the topic";
  return {
    provider,
    model: model || "demo-model",
    answer: `Here's a concise take on **${topic}**.

## Key options
1. **Acme Pro** — strong all-rounder with the widest integrations.
2. **NovaSuite** — best value for small teams.
3. **Lumen** — most polished experience, premium price.

Most reviewers ([example source](https://example.com/guide)) agree the right pick depends on your budget and team size. For getting started, *Acme Pro* is the safest default.

> Tip: trial two options before committing — onboarding effort matters more than the feature checklist.`,
    reasoning: null,
    sources: [
      { title: "Best tools guide — Example", url: "https://example.com/guide" },
      { title: "2026 comparison — Review Hub", url: "https://reviewhub.example/compare" },
    ],
    inputTokens: 180,
    outputTokens: 240,
    reasoningTokens: 0,
    webSearch: true,
    cost: 0.0241,
    datetime: null,
    fanOut: [`best ${topic} 2026`, `${topic} comparison`],
  };
}

/**
 * Whether an answer is demoAnswer's, known by its opening and its made-up source. Saved runs have no
 * label for samples, and AI Responses used to save them, so keep this working if demoAnswer changes.
 */
export const isSampleAnswer = (a: { answer?: unknown; sources?: { url?: string }[] } | null | undefined): boolean =>
  /^Here's a concise take on \*\*/.test(String(a?.answer ?? "")) &&
  Array.isArray(a?.sources) &&
  a.sources.some((s) => s?.url === "https://example.com/guide");

export interface AiBrandMention {
  name: string;
  sentiment: Sentiment;
  mentionedBy: ProviderId[];
  note?: string;
}

export interface AiAnalysis {
  intent: string;
  intentSummary: string;
  consensus: string[];
  divergence: string[];
  brands: AiBrandMention[];
  facts: string[];
  brainstorm: string[];
  relatedTopics: string[];
}

/** The sample cross-assistant analysis, attributed to whichever providers ran. */
export function demoAnalysis(providers: ProviderId[]): AiAnalysis {
  const mentionedBy = providers.length ? providers : PROVIDERS;
  return {
    intent: "Commercial research",
    intentSummary: "The user is comparing options before a purchase decision.",
    consensus: [
      "All assistants name Acme Pro as the strongest all-rounder.",
      "The right choice depends on budget and team size.",
    ],
    divergence: ["Assistants differ on the best value pick for small teams (NovaSuite vs Lumen)."],
    brands: [
      { name: "Acme Pro", sentiment: "positive", mentionedBy, note: "the safest all-rounder" },
      {
        name: "NovaSuite",
        sentiment: "neutral",
        mentionedBy: mentionedBy.slice(0, 2),
        note: "value pick for small teams",
      },
      {
        name: "Lumen",
        sentiment: "neutral",
        mentionedBy: mentionedBy.slice(0, 1),
        note: "premium, most polished",
      },
    ],
    facts: [
      "Three main options recur: Acme Pro, NovaSuite and Lumen.",
      "Acme Pro is the most-recommended default to start with.",
    ],
    brainstorm: [
      "Ask for a feature-by-feature comparison table.",
      "Request pricing tiers for a 10-person team.",
      "Compare onboarding effort across the three.",
    ],
    relatedTopics: [
      "free alternatives",
      "migration guides",
      "integration ecosystems",
      "annual vs monthly pricing",
    ],
  };
}

/** What the save route persists: the prompt plus every answer and the analysis. */
export interface AiBundle {
  prompt: string;
  createdAt: string;
  answers: AiAnswer[];
  analysis: AiAnalysis | null;
}
