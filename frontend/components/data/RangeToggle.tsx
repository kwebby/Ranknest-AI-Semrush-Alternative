"use client";

import { Segmented } from "@/components/v2/Segmented";
import type { RangeKey } from "@/lib/gsc/types";

/**
 * The 7d / 28d / 3m / 6m / 12m / 16m segmented control on every ranged report.
 *
 * 16 months is Search Console's own retention limit — there is deliberately no
 * option past it because the API would silently clamp the window.
 */

interface RangeOption {
  key: RangeKey;
  label: string;
  short: string;
  days: number;
}

const RANGES: RangeOption[] = [
  { key: "7d", label: "Last 7 days", short: "7d", days: 7 },
  { key: "28d", label: "Last 28 days", short: "28d", days: 28 },
  { key: "90d", label: "Last 3 months", short: "3m", days: 90 },
  { key: "180d", label: "Last 6 months", short: "6m", days: 180 },
  { key: "365d", label: "Last 12 months", short: "12m", days: 365 },
  { key: "480d", label: "Last 16 months", short: "16m", days: 480 },
];

/** "Last 28 days" for "28d" — how a ranged report names its window (row actions quote it). */
export const rangeLabel = (key: RangeKey): string => RANGES.find((r) => r.key === key)?.label ?? key;

export function RangeToggle({
  range,
  onRange,
}: {
  range: RangeKey;
  onRange: (range: RangeKey) => void;
}) {
  return (
    <Segmented
      label="Date range"
      options={RANGES.map((option) => ({ value: option.key, label: option.short, title: option.label }))}
      value={range}
      onChange={onRange}
    />
  );
}

/** Every range, for pages that keep the one chosen in their address. */
export const RANGE_KEYS: readonly RangeKey[] = RANGES.map((option) => option.key);
