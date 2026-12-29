// lib/geo/prompts for the saving tests: Prompt Research's paid lookup, counted. It never asks DataForSEO or
// an AI model. Its state is shared, as every test file in a folder runs in one process.
import { demoPromptResearch } from "@/lib/geo/prompts-demo";
import type { PromptResearchOpts } from "@/lib/geo/prompts";

const shared = globalThis as unknown as { __paidResearch?: { calls: number } };
/** How many times the paid lookup ran. */
export const paidResearch = (shared.__paidResearch ??= { calls: 0 });

export async function promptResearch(opts: PromptResearchOpts) {
  paidResearch.calls += 1;
  // A real (not sample) report: the route saves only those.
  return { ...demoPromptResearch(opts.seed, opts.locationName ?? "United States", opts.languageCode ?? "en", new Date().toISOString()), demo: false, note: undefined };
}
