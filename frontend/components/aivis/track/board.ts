import { impressionsChanged } from "@/lib/geo/visibility/keywords";
import type { SkippedCheck, VisKeyword, VisPlatform } from "@/lib/geo/visibility/types";

/**
 * What the Keywords board shows: which keywords the batch on the price card would check. It follows
 * the run's own rules (lib/geo/visibility/runner planRun), and takes every count from the same
 * answers as the price card and the table. Pure, so it's tested (__tests__/board.test.ts). Nothing
 * here starts anything.
 */

/** A keyword of the set. `done`: checked on every picked platform that answers it. */
export type SetRow = VisKeyword & { done?: boolean };

/** The most cards a lane shows. */
export const CARDS = 40;
/** How many keywords the board asks for at once. */
export const PAGE_ROWS = 100;
/** The server's most, for when the batch isn't simply the next unchecked keywords. */
export const POOL_ROWS = 500;

export interface BatchChoice {
  /** "Next" or "Top" this many, or all of them. */
  mode: "top" | "all";
  top: number;
  /** "Re-check keywords already checked" is on. */
  recheck: boolean;
  /** Only keywords whose impressions changed. */
  kind: "all" | "changed";
}

/**
 * The usual batch is the next keywords not checked yet. Re-checks draw from every keyword instead, so
 * none is skipped for being checked already.
 */
export const isNextBatch = (c: Pick<BatchChoice, "recheck" | "kind">): boolean => !c.recheck && c.kind !== "changed";

/** Where the keywords after the batch start, in a list read `PAGE_ROWS` at a time. Null when the batch is all of them. */
export function afterBatch(c: Pick<BatchChoice, "mode" | "top">): { page: number; skip: number } | null {
  return c.mode === "all" ? null : { page: Math.floor(c.top / PAGE_ROWS) + 1, skip: c.top % PAGE_ROWS };
}

/** One page of the set, and which page it really is: the server answers a page past the end with the last one. */
export interface SetPage<T> {
  rows: T[];
  page: number;
}

/**
 * The next batch's first keywords, and the first ones waiting after it. `first` is page 1 of the
 * unchecked keywords, and `later` is the page where the waiting ones start, when that isn't page 1.
 */
export function splitNext<T>(c: Pick<BatchChoice, "mode" | "top">, first: readonly T[], later: SetPage<T> | null): { batch: T[]; waiting: T[] } {
  const after = afterBatch(c);
  if (!after) return { batch: [...first], waiting: [] };
  if (after.page === 1) return { batch: first.slice(0, after.skip), waiting: first.slice(after.skip) };
  // Any other page than the one asked for is the last one, and everything on it is in the batch.
  return { batch: [...first], waiting: later?.page === after.page ? later.rows.slice(after.skip) : [] };
}

/**
 * Splits the first keywords, in the run's order, into the batch and the rest. Only for re-checks. The
 * rows must start from the first one: then each row's place is known, however many more there are.
 */
export function splitPool<T extends Pick<VisKeyword, "impressions" | "checkedImpressions">>(rows: readonly T[], c: BatchChoice): { batch: T[]; rest: T[] } {
  const limit = c.mode === "all" ? Infinity : c.top;
  const batch: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    const fits = (c.kind !== "changed" || impressionsChanged(row)) && batch.length < limit;
    (fits ? batch : rest).push(row);
  }
  return { batch, rest };
}

export interface LaneCounts {
  batch: number;
  waiting: number;
  skipped: number;
  /** In a language none of the picked platforms answers, so never sent. */
  unanswered: number;
}

/**
 * How many keywords each lane has. The batch is the price card's own number. The next batch's lanes
 * add up to the "checked" and "to go" beside it, and a re-check's add up to the table's total.
 */
export function laneCounts(
  next: boolean,
  batch: number,
  progress: { checked: number; toGo: number; unanswered: number; notFetched: number },
): LaneCounts {
  const { checked, toGo, unanswered, notFetched } = progress;
  if (next) return { batch, waiting: Math.max(0, toGo + notFetched - batch), skipped: checked, unanswered };
  return { batch, waiting: Math.max(0, checked + toGo + unanswered + notFetched - batch), skipped: 0, unanswered: 0 };
}

/** The platforms a keyword in the batch would be sent to: the next batch leaves out those that already have its result. */
export function sentTo(k: Pick<VisKeyword, "key" | "checkedOn">, platforms: readonly VisPlatform[], next: boolean, skipped: readonly SkippedCheck[]): VisPlatform[] {
  return platforms.filter((p) => !(next && k.checkedOn?.[p]) && !skipped.some((s) => s.key === k.key && s.platform === p));
}
