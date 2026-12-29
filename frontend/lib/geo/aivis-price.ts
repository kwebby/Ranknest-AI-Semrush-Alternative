/**
 * What a "Report" run of AI Visibility, and its Compare table, can cost at list price: the calls of lib/geo/aivis.ts, one by
 * one. Pure and client-safe: the page asks with these before it runs.
 */

import { aiVolumeCallPrice, LLM_MENTIONS_PRICE, llmMentionsCallCeiling, llmMentionsCountPrice, roundUsd } from "@/lib/dataforseo/prices";

/** For each of the two engines: searches of 100, 50 and 50 rows, two counts and three top lists. */
const SEARCHES = [100, 50, 50];
const COUNTS = 5;

/** Every LLM Mentions call of one report. */
export const AIVIS_REPORT_CALLS = 2 * (SEARCHES.length + COUNTS);

/** `low` when no question names or cites you, `high` when every search comes back full. */
export function aiVisReportPrice(): { low: number; high: number } {
  const rest = 2 * COUNTS * llmMentionsCountPrice() + aiVolumeCallPrice(1);
  return {
    low: roundUsd(2 * SEARCHES.length * LLM_MENTIONS_PRICE.perRequest + rest),
    high: roundUsd(2 * SEARCHES.reduce((sum, rows) => sum + llmMentionsCallCeiling(rows), 0) + rest),
  };
}

/** One call that counts you and up to four others. */
export const aiVisComparePrice = (): number => llmMentionsCountPrice();
