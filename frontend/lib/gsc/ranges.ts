/**
 * The date-range picker options and the window arithmetic behind them.
 *
 * Every window ends 3 days back: Search Console data for the last ~2 days is
 * incomplete, so including it would make every trend look like a cliff. The
 * "previous" window is the same length ending the day before the current one, which
 * is what all the delta percentages compare against.
 *
 * Pure — client-safe.
 */

import type { RangeKey, RangeWindows } from "./types";

export interface RangeOption {
  key: RangeKey;
  label: string;
  /** Compact label for the segmented control. */
  short: string;
  days: number;
}

export const RANGES: RangeOption[] = [
  { key: "7d", label: "Last 7 days", short: "7d", days: 7 },
  { key: "28d", label: "Last 28 days", short: "28d", days: 28 },
  { key: "90d", label: "Last 3 months", short: "3m", days: 90 },
  { key: "180d", label: "Last 6 months", short: "6m", days: 180 },
  { key: "365d", label: "Last 12 months", short: "12m", days: 365 },
  { key: "480d", label: "Last 16 months", short: "16m", days: 480 },
];

/** Narrows an untrusted `?range=` query param. */
export function isRangeKey(value: string | null | undefined): value is RangeKey {
  return !!(value && RANGES.some((r) => r.key === value));
}

function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Current + previous windows for a range key. Unknown keys fall back to 28 days. */
export function rangeWindows(range: RangeKey): RangeWindows {
  const days = RANGES.find((r) => r.key === range)?.days ?? 28;

  const curEnd = new Date();
  curEnd.setUTCDate(curEnd.getUTCDate() - 3); // GSC lag
  const curStart = new Date(curEnd);
  curStart.setUTCDate(curEnd.getUTCDate() - (days - 1));
  const prevEnd = new Date(curStart);
  prevEnd.setUTCDate(curStart.getUTCDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setUTCDate(prevEnd.getUTCDate() - (days - 1));

  return {
    cur: { startDate: ymd(curStart), endDate: ymd(curEnd) },
    prev: { startDate: ymd(prevStart), endDate: ymd(prevEnd) },
    days,
  };
}
