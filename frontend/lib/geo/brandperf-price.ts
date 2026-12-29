/**
 * How many paid calls one Brand Performance report makes, for the page's question and AI chat's cards.
 * Keep it in step with lib/geo/brandperf.ts (components/brandperf/__tests__/jobs.test.ts checks it).
 *
 * Pure: client-safe.
 */

/** 2 cross-brand counts, 2 brand searches, 2 top-domain lists, 2 cited-domain counts, 4 cited-domain searches, web sentiment and its trend. */
const EVERY_REPORT = 14;

/** Calls to the user's AI model, when one is set up: the brand, its competitors, and what to do next. */
export const BRANDPERF_AI_CALLS = 3;

/**
 * DataForSEO calls: one more to find competitors when none are named, and, when an AI model will read
 * them, one for each competitor's answers. How many it will find isn't known, so that's a range.
 */
export function brandPerfCalls(competitors: number, ai: boolean): { low: number; high: number } {
  const base = EVERY_REPORT + (competitors ? 0 : 1);
  return { low: base + (ai ? competitors : 0), high: base + (ai ? competitors || 4 : 0) };
}
