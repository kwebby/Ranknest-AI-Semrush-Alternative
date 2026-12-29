import type { RowActionItem } from "@/components/actions/actionItems";
import type { ExportRow } from "@/lib/export";
import type { PromptCard, PromptCategory, PromptIntent, PromptResearchReport } from "@/lib/geo/types";
import { PROMPT_CATEGORIES } from "@/lib/geo/prompts-demo";
import { compactNumber } from "@/lib/reports/meta";

/** Prompt Research's data, and how its numbers are written. No React and no requests. */

export const CATEGORY_NAMES = PROMPT_CATEGORIES.map((c) => c.name);
export const CATEGORY_DESCRIPTIONS = Object.fromEntries(PROMPT_CATEGORIES.map((c) => [c.name, c.description]));

/** A prompt and the category it's shown in. */
export interface Row {
  /** The same prompt could come back in two categories. */
  key: string;
  category: string;
  card: PromptCard;
}

export const rowsOf = (categories: readonly PromptCategory[]): Row[] =>
  categories.flatMap((category) => category.cards.map((card) => ({ key: `${category.name}\n${card.prompt}`, category: category.name, card })));

export type Level = "Easy" | "Medium" | "Hard";

export function levelOf(value: number | null | undefined): Level | null {
  if (value == null) return null;
  return value < 30 ? "Easy" : value < 60 ? "Medium" : "Hard";
}

export const difficultyLabel = (value: number | null | undefined): string => levelOf(value) ?? "—";

export const volumeText = (volume: number | null): string => (volume == null ? "—" : compactNumber(volume));

/** "68% up", "4% down", "No change". Null without a volume or a trend, as on the cards. */
export function trendText(card: PromptCard): string | null {
  if (card.trendPct == null || card.aiSearchVolume == null) return null;
  return card.trendPct === 0 ? "No change" : `${Math.abs(card.trendPct)}% ${card.trendPct > 0 ? "up" : "down"}`;
}

const INTENTS: Record<PromptIntent, string> = {
  informational: "Informational",
  commercial: "Commercial",
  transactional: "Transactional",
  navigational: "Navigational",
  unknown: "Unknown",
};

/** "Commercial 83%": the intent, and how sure DataForSEO is of it. */
export function intentText(card: PromptCard): string {
  const name = INTENTS[card.intent] ?? INTENTS.unknown;
  return card.intentConfidence != null && card.intent !== "unknown" ? `${name} ${Math.round(100 * card.intentConfidence)}%` : name;
}

export const difficultyText = (card: PromptCard): string => (card.difficulty == null ? "—" : `${difficultyLabel(card.difficulty)} · ${card.difficulty}${card.difficultyEstimated ? " *" : ""}`);

export const ESTIMATED = "Estimated — DataForSEO had no SERP data for this prompt";

export const promptItem = ({ card, category }: Row): RowActionItem => ({
  source: "Prompt research",
  title: card.prompt,
  // A researched prompt is copied to paste into ChatGPT, Perplexity… — just the prompt.
  copy: card.prompt,
  fields: [
    ["Category", card.category || category],
    ["AI search volume", card.aiSearchVolume == null ? null : compactNumber(card.aiSearchVolume)],
    ["Trend", card.trendPct != null && card.aiSearchVolume != null ? `${card.trendPct >= 0 ? "+" : "-"}${Math.abs(card.trendPct)}%` : null],
    ["Intent", card.intentConfidence != null && card.intent !== "unknown" ? `${card.intent} (${Math.round(100 * card.intentConfidence)}%)` : card.intent],
    ["Words", card.wordCount],
    ["Difficulty", card.difficulty == null ? null : `${difficultyLabel(card.difficulty)} · ${card.difficulty}` + (card.difficultyEstimated ? " (estimated)" : "")],
  ],
});

/** Every prompt, for the CSV and Google Sheets exports. Filters and views never change it. */
export function exportData(report: PromptResearchReport): { headers: string[]; rows: ExportRow[] } {
  return {
    headers: ["Category", "Prompt", "AI search volume", "Intent", "Intent confidence", "Difficulty", "Difficulty label", "Word count", "Trend %"],
    rows: report.categories.flatMap((category) =>
      category.cards.map((card) => [
        category.name,
        card.prompt,
        card.aiSearchVolume ?? "",
        card.intent,
        card.intentConfidence == null ? "" : `${Math.round(100 * card.intentConfidence)}%`,
        card.difficulty ?? "",
        difficultyLabel(card.difficulty),
        card.wordCount,
        card.trendPct ?? "",
      ]),
    ),
  };
}

/** The key a run is saved under (app/api/geo/prompt-research): the same search replaces its last run. */
export const savedQuery = (seed: string, location: string, language: string): string =>
  [seed, location, language].map((part) => part.trim().toLowerCase()).join("::");
