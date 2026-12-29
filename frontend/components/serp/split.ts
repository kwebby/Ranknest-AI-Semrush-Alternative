import type { SerpAnalysis, SerpReport } from "@/lib/serp/types";

/**
 * How the AI analysis is split: beside the results as far down as they reach, and the rest below both,
 * at full width. Otherwise the longer side would leave the other empty when you scroll.
 */

export type LongSection = "facts" | "words" | "ideas" | "social";

/** Roughly how tall each part is beside the results, in px. */
const INTRO = 290;
const HEIGHT: Record<LongSection, number> = { facts: 400, words: 330, ideas: 850, social: 900 };
const RESULT = 110;
const ANSWER = 800;

/** The long sections an analysis has, in order. */
export function longSections(a: Pick<SerpAnalysis, "facts" | "relatedKeywords" | "topicIdeas" | "social">): LongSection[] {
  const all: [LongSection, unknown[]][] = [["facts", a.facts], ["words", a.relatedKeywords], ["ideas", a.topicIdeas], ["social", a.social]];
  return all.filter(([, items]) => items.length > 0).map(([key]) => key);
}

/** Roughly how tall the first page of results is, with the engine's own answer above them. */
export function resultsHeight(report: Pick<SerpReport, "rows" | "aiSummary" | "aiMode">, pageSize: number): number {
  return Math.min(report.rows.length, pageSize) * RESULT + (report.aiMode || report.aiSummary ? ANSWER : 0);
}

/** How many long sections go beside results this tall: the number that brings the two sides closest. */
export function besideCount(sections: readonly LongSection[], results: number): number {
  let side = INTRO;
  let count = 0;
  for (const section of sections) {
    if (side + HEIGHT[section] / 2 > results) break;
    side += HEIGHT[section];
    count += 1;
  }
  return count;
}
