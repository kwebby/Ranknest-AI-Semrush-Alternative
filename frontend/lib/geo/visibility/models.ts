/**
 * Which model answers for the optional Claude and Perplexity checks: the CHEAPEST web-searching
 * model of the provider (Claude: Haiku, then Sonnet, then anything else, Opus last; Perplexity:
 * Sonar, then Sonar Pro, then the reasoning and research models), an undated alias before a dated
 * snapshot. Never "the first in DataForSEO's list": that list leads with Sonnet and has Opus models,
 * and one Opus web-search answer cost $0.55 in DataForSEO's own docs sample.
 *
 * The list is DataForSEO's (a free GET, shared with AI Responses' 10-minute cache), else the
 * built-in fallback list. Server-only.
 */

import { llmModels, type LlmModel } from "@/lib/dataforseo/llm";
import type { LlmAnswerProvider } from "@/lib/dataforseo/prices";
import { fallbackModels } from "@/lib/geo/ai-responses";
import type { VisPlatform } from "./types";

const modelCache = (): Map<string, { at: number; models: LlmModel[] }> => {
  const g = globalThis as typeof globalThis & { __llmModelCache?: Map<string, { at: number; models: LlmModel[] }> };
  return (g.__llmModelCache ??= new Map());
};

async function modelsOf(provider: LlmAnswerProvider): Promise<LlmModel[]> {
  const cached = modelCache().get(provider);
  if (cached && Date.now() - cached.at < 600_000) return cached.models;
  try {
    const models = await llmModels(provider);
    if (models.length) {
      modelCache().set(provider, { at: Date.now(), models });
      return models;
    }
  } catch {
    // the built-in list below
  }
  return fallbackModels(provider);
}

/**
 * Cheapest first: the families in price order. A name matching none sorts after all of them. ChatGPT
 * and Gemini (AI Responses' defaults and writing research) follow prices.ts's families.
 */
const TIERS: Record<LlmAnswerProvider, RegExp[]> = {
  claude: [/haiku/i, /sonnet/i, /^(?!.*opus)/i, /opus/i],
  perplexity: [/^sonar$/i, /^sonar-pro$/i, /reasoning(?!-pro)/i, /reasoning-pro/i, /deep/i],
  chat_gpt: [/nano/i, /^gpt-[\d.]+o?-mini/i, /^gpt-(4o|4\.1|5)/i, /^o\d.*mini/i, /^o\d/i],
  gemini: [/flash-lite/i, /flash/i, /pro/i],
};

const dated = (name: string) => /\d{8}$/.test(name);

/** The cheapest web-searching model in `models` (null when none searches). */
export function cheapestWebModel(provider: LlmAnswerProvider, models: Pick<LlmModel, "name" | "webSearch">[]): string | null {
  const web = models.filter((m) => m.webSearch && m.name);
  if (!web.length) return null;
  const rank = (name: string) => {
    const i = TIERS[provider].findIndex((re) => re.test(name));
    return i < 0 ? TIERS[provider].length : i;
  };
  return [...web].sort((a, b) => rank(a.name) - rank(b.name) || Number(dated(a.name)) - Number(dated(b.name)))[0].name;
}

/**
 * The model the app asks for `provider` when the user has not picked one (AI Responses' default, AI
 * chat's ai_responses, writing research): the cheapest web-searching model of DataForSEO's list — the
 * 10-minute cache AI Responses shares — else of the built-in list. A free GET at most.
 */
export async function defaultAnswerModel(provider: LlmAnswerProvider, opts: { anySearch?: boolean } = {}): Promise<string | null> {
  const listed = await modelsOf(provider);
  // anySearch: the caller does not search the web (writing research), so every listed model qualifies.
  const pool = opts.anySearch ? listed.map((m) => ({ ...m, webSearch: true })) : listed;
  return cheapestWebModel(provider, pool) ?? cheapestWebModel(provider, fallbackModels(provider));
}

/** platform → model name, for the answer platforms among `platforms`. */
export async function answerModels(platforms: VisPlatform[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of platforms) {
    if (p !== "claude" && p !== "perplexity") continue;
    const name = cheapestWebModel(p, await modelsOf(p)) ?? cheapestWebModel(p, fallbackModels(p));
    if (name) out[p] = name;
  }
  return out;
}
