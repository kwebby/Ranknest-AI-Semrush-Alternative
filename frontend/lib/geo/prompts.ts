/**
 * Prompt Research — what people actually ask AI assistants about a topic, with AI search
 * volume, intent and difficulty attached.
 *
 * The pipeline is: real Google queries (ideas + suggestions) → an LLM pass that rewrites
 * and categorises them into search-style prompts → DataForSEO enrichment (AI volume,
 * difficulty, intent) → report.
 *
 * Enrichment runs through Promise.allSettled, not Promise.all: AI search volume and
 * bulk difficulty are separate products a user may not have, and losing one must only
 * blank that column (with a note) rather than fail the run. When difficulty is missing
 * it is estimated from the prompt itself and flagged as estimated on the card.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import {
  QUESTION_KEYWORD_FILTERS,
  aiKeywordSearchVolume,
  bulkKeywordDifficulty,
  keywordIdeas,
  keywordSuggestions,
  searchIntent,
} from "@/lib/keywords/api";
import { generatePrompts } from "./prompt-gen";
import {
  buildCategory,
  buildPromptReport,
  demoPromptResearch,
  estimateDifficulty,
  monthlyHistory,
  normalizeIntent,
  toPromptCard,
} from "./prompts-demo";
import type { PromptCard, PromptResearchReport } from "./types";

export type PromptResearchOpts = {
  seed: string;
  locationName?: string;
  languageCode?: string;
  /** The exact property whose Brand Voice goes to the model. Without one, no brand does. */
  brandSite?: string | null;
};

/** How many prompts we enrich — DataForSEO is billed per keyword, so this is capped. */
const MAX_PROMPTS = 60;
/** How many real queries we feed the model as style anchors. */
const MAX_REAL_QUERIES = 80;

/**
 * Real Google queries for the topic: question-shaped ideas plus plain suggestions.
 * Both are best-effort — the LLM pass works (worse) without them.
 */
async function realQueries(seed: string, locationName: string, languageCode: string): Promise<string[]> {
  const [ideas, suggestions] = await Promise.all([
    keywordIdeas([seed], {
      locationName,
      languageCode,
      limit: 60,
      filters: QUESTION_KEYWORD_FILTERS,
    }).catch(() => []),
    keywordSuggestions(seed, { locationName, languageCode, limit: 40 }).catch(() => []),
  ]);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...ideas, ...suggestions]) {
    const keyword = item.keyword?.trim();
    if (!keyword) continue;
    const key = keyword.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
    if (out.length >= MAX_REAL_QUERIES) break;
  }
  return out;
}

/** Run prompt research for a topic. */
export async function promptResearch(opts: PromptResearchOpts): Promise<PromptResearchReport> {
  const seed = opts.seed.trim();
  if (!seed) throw new Error("empty_seed");
  const locationName = opts.locationName?.trim() || "United States";
  const languageCode = opts.languageCode?.trim() || "en";
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials()))
    return demoPromptResearch(seed, locationName, languageCode, generatedAt);

  const queries = await realQueries(seed, locationName, languageCode);
  const generated = await generatePrompts(seed, { realQueries: queries, brandSite: opts.brandSite });
  // No prompts at all → the demo report, but keep the note explaining why.
  if (generated.items.length === 0)
    return { ...demoPromptResearch(seed, locationName, languageCode, generatedAt), note: generated.note };

  const seen = new Map<string, string>();
  const prompts: { category: string; prompt: string }[] = [];
  for (const item of generated.items) {
    const key = item.prompt.toLowerCase();
    if (seen.has(key)) continue;
    seen.set(key, item.category);
    prompts.push(item);
    if (prompts.length >= MAX_PROMPTS) break;
  }

  const phrases = prompts.map((item) => item.prompt);
  const [volumes, difficulties, intents] = await Promise.allSettled([
    aiKeywordSearchVolume(phrases, { locationName, languageCode }),
    bulkKeywordDifficulty(phrases, { locationName, languageCode }),
    searchIntent(phrases, { languageCode }),
  ]);

  const volumeByPrompt = new Map<string, { volume: number | null; history: number[] }>();
  if (volumes.status === "fulfilled") {
    for (const item of volumes.value) {
      if (!item?.keyword) continue;
      volumeByPrompt.set(item.keyword.toLowerCase(), {
        volume: item.ai_search_volume ?? null,
        history: monthlyHistory(item.ai_monthly_searches),
      });
    }
  }
  const difficultyByPrompt = difficulties.status === "fulfilled" ? difficulties.value : {};
  const intentByPrompt = intents.status === "fulfilled" ? intents.value : {};

  const cards: PromptCard[] = prompts.map(({ prompt, category }) => {
    const key = prompt.toLowerCase();
    const volume = volumeByPrompt.get(key);
    const intentEntry = intentByPrompt[key];
    const intent = normalizeIntent(intentEntry?.label);
    const difficulty = difficultyByPrompt[key];
    const hasDifficulty = difficulty != null;
    return toPromptCard({
      prompt,
      category,
      aiSearchVolume: volume?.volume ?? null,
      intent,
      intentConfidence: intentEntry?.probability ?? null,
      difficulty: hasDifficulty ? difficulty : estimateDifficulty(prompt, intent),
      difficultyEstimated: !hasDifficulty,
      history: volume?.history ?? [],
    });
  });

  const byCategory = new Map<string, PromptCard[]>();
  for (const card of cards) {
    const list = byCategory.get(card.category) ?? [];
    list.push(card);
    byCategory.set(card.category, list);
  }
  const categories = [...byCategory.entries()].map(([name, list]) => buildCategory(name, list));

  const notes: string[] = [];
  if (generated.note) notes.push(generated.note);
  if (volumes.status === "rejected") notes.push("AI search volume was unavailable — volumes may be blank.");
  if (difficulties.status === "rejected")
    notes.push("Keyword difficulty was unavailable — difficulty is estimated.");

  return buildPromptReport({
    seed,
    locationName,
    languageCode,
    generatedAt,
    categories,
    note: notes.length ? notes.join(" ") : undefined,
  });
}
