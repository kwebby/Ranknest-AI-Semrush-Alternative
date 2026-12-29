import type { PlatformSummary, TrendPoint, VisPlatform } from "@/lib/geo/visibility/types";

/**
 * The Overview's sums, worked out only from what the report sends. Pure, so they're tested
 * (__tests__/figures.test.ts). "Checked" is the app's: a check whose answer came back, with or
 * without an AI answer in it. A failed or skipped check isn't one.
 */

/** Each platform's parts. They add up to its Checked number. */
export const partsOf = (p: Pick<PlatformSummary, "cited" | "mentioned" | "absent" | "noAnswer">) => p.cited + p.mentioned + p.absent + p.noAnswer;

/** All the platforms together. */
export function sumPlatforms(platforms: readonly PlatformSummary[]) {
  const sum = (of: (p: PlatformSummary) => number) => platforms.reduce((total, p) => total + of(p), 0);
  return {
    checked: sum((p) => p.checked),
    answered: sum((p) => p.answered),
    cited: sum((p) => p.cited),
    mentioned: sum((p) => p.mentioned),
    absent: sum((p) => p.absent),
    noAnswer: sum((p) => p.noAnswer),
    failed: sum((p) => p.failed),
    skipped: sum((p) => p.skipped),
  };
}

/** The share of a platform's answers that cite you. Null when it gave no AI answer. */
export const answerRate = (p: Pick<PlatformSummary, "cited" | "answered">): number | null => (p.answered ? p.cited / p.answered : null);

export interface RatePoint {
  runId: string;
  at: string;
  cited: number;
  checked: number;
  /** The share of checked keywords that cite you. A rate, not a count: a small run would look like a drop. */
  rate: number;
  /** The change in points since the run before, when both checked this platform. */
  delta: number | null;
}

/** One platform after each run, oldest first. Null where no keyword had been checked on it yet. */
export function ratePoints(trend: readonly TrendPoint[], platform: VisPlatform): (RatePoint | null)[] {
  let before: number | null = null;
  return trend.map((t) => {
    const v = t.byPlatform[platform];
    const rate = v?.checked ? v.cited / v.checked : null;
    const point = v && rate !== null ? { runId: t.runId, at: t.at, cited: v.cited, checked: v.checked, rate, delta: before === null ? null : Math.round((rate - before) * 100) } : null;
    before = rate;
    return point;
  });
}

/** The top of the scale all the platforms' charts share: the next round tenth at or above the highest rate. */
export function scaleTop(rates: readonly number[]): number {
  const highest = Math.max(0, ...rates);
  return Math.max(1, Math.min(10, Math.ceil(Math.round(highest * 1000) / 100))) / 10;
}

/** A line's unbroken stretches: a run that didn't cover the platform leaves a gap, never a made-up point. */
export function stretches<T>(points: readonly (T | null)[]): { from: number; points: T[] }[] {
  const out: { from: number; points: T[] }[] = [];
  let open = false;
  points.forEach((p, i) => {
    if (p === null) open = false;
    else if (open) out[out.length - 1].points.push(p);
    else {
      out.push({ from: i, points: [p] });
      open = true;
    }
  });
  return out;
}

/** The most squares one picture of the keywords has. */
export const SQUARES = 100;

/**
 * One square for each keyword, up to 100. For more than that, each of 100 squares is 1% of them. A
 * keyword that's cited always fills at least one, and one that isn't always leaves at least one empty.
 */
export function squares(cited: number, total: number): { filled: number; total: number; each: "keyword" | "percent" } {
  if (total <= SQUARES) return { filled: Math.min(cited, total), total, each: "keyword" };
  const filled = Math.round((cited / total) * SQUARES);
  return { filled: cited === 0 ? 0 : cited >= total ? SQUARES : Math.max(1, Math.min(SQUARES - 1, filled)), total: SQUARES, each: "percent" };
}
