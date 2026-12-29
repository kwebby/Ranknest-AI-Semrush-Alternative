import { niceStep } from "@/components/reports/kit";

/**
 * The engine charts' arithmetic, apart from React so it can be tested on its own: shares that add up,
 * stacking, scales, the dumbbell's gaps and order, quadrants, and where point names can go.
 */

/* ---------------------------------------------------------------- values */

/** A row's number under `key`, or null when it's missing (undefined, null, NaN, or not a number). */
export function valueAt(row: object, key: string): number | null {
  const v = (row as Record<string, unknown>)[key];
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** 3 → "3", 2.46 → "2.5", 1234.5 → "1,234.5". */
export const trimmed = (n: number, decimals = 1): string => n.toLocaleString("en-US", { maximumFractionDigits: decimals });

/** 50 → "50%", 33.3 → "33.3%". */
export const percentText = (p: number, decimals = 1): string => `${trimmed(p, decimals)}%`;

/* ---------------------------------------------------------------- shares */

/**
 * Splits `total` whole units between `values` in proportion, by largest remainder, so the parts always
 * add up to `total` exactly. Ties go to the bigger value, then the earlier one. Missing, negative and zero
 * values get nothing; when nothing has a value, every part is 0.
 */
export function largestRemainder(values: readonly (number | null | undefined)[], total: number): number[] {
  const clean = values.map((v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0));
  const sum = clean.reduce((s, v) => s + v, 0);
  const units = Math.max(0, Math.round(total));
  if (!sum || !units) return clean.map(() => 0);
  const quotas = clean.map((v) => (v / sum) * units);
  const parts = quotas.map(Math.floor);
  const order = quotas
    .map((q, i) => ({ i, rest: q - Math.floor(q) }))
    .filter(({ i }) => clean[i] > 0)
    .sort((a, b) => b.rest - a.rest || clean[b.i] - clean[a.i] || a.i - b.i);
  let left = units - parts.reduce((s, p) => s + p, 0);
  for (let k = 0; left > 0; k++, left--) parts[order[k % order.length].i]++;
  return parts;
}

/** Each value's share in percent, to `decimals` places, adding up to exactly 100 (all 0 when nothing has a value). */
export function shareSplit(values: readonly (number | null | undefined)[], decimals = 1): number[] {
  const scale = 10 ** decimals;
  return largestRemainder(values, 100 * scale).map((units) => units / scale);
}

/* -------------------------------------------------------------- stacking */

export interface StackedDay {
  date: string;
  /** Each series' value, or null when it's missing. Negative values count as 0. */
  values: (number | null)[];
  total: number;
  /** Each series' share of the day in percent, adding up to exactly 100. Empty when the day's total is 0. */
  shares: number[];
  /** Where each band ends, counted from the bottom: 0 to 1 for shares, the running total when absolute. */
  tops: number[];
  /** Nothing to draw: every value is missing, or (for shares) the total is 0. Drawn as a gap. */
  empty: boolean;
}

export function stackDays(points: readonly { date: string }[], keys: readonly string[], absolute = false): StackedDay[] {
  return points.map((point) => {
    const values = keys.map((key) => {
      const v = valueAt(point, key);
      return v === null ? null : Math.max(0, v);
    });
    const total = values.reduce<number>((s, v) => s + (v ?? 0), 0);
    let run = 0;
    const tops = values.map((v) => (run += absolute ? (v ?? 0) : total > 0 ? (v ?? 0) / total : 0));
    return {
      date: String(point.date),
      values,
      total,
      shares: total > 0 ? shareSplit(values) : [],
      tops,
      empty: values.every((v) => v === null) || (!absolute && total === 0),
    };
  });
}

/**
 * The series a share line follows: the one with the smallest total (ties go to the later one). Its share
 * moves on a scale that fits it, where a 0–100% band would leave it a sliver; the others have the rest.
 */
export function minorIndex(sums: readonly number[]): number {
  let at = sums.length - 1;
  for (let k = sums.length - 2; k >= 0; k--) if (sums[k] < sums[at]) at = k;
  return Math.max(0, at);
}

/**
 * Series `k`'s share of each day in percent (0–100), or null when the day can't be split: a series has
 * no value that day (so its part is unknown, not 0), or the day's total is 0.
 */
export function shareLine(days: readonly StackedDay[], k: number): (number | null)[] {
  return days.map((d) => (d.total > 0 && d.values.every((v) => v !== null) ? (100 * (d.values[k] ?? 0)) / d.total : null));
}

/** The unbroken runs of values that aren't null, as [first, last] indexes. */
export const runsOfValues = (values: readonly (number | null)[]): [number, number][] => runsOf(values.map((v) => ({ empty: v === null })));

/** The unbroken runs of days that have something to draw, as [first, last] indexes. */
export function runsOf(days: readonly { empty: boolean }[]): [number, number][] {
  const runs: [number, number][] = [];
  days.forEach((day, i) => {
    if (day.empty) return;
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  });
  return runs;
}

/* ----------------------------------------------------------------- dates */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ISO = /^(\d{4})-(\d{2})-(\d{2})/;

/** "2026-11-24" → "Nov 24". Anything else is shown as it is. */
export function shortDate(date: string): string {
  const m = ISO.exec(date);
  return m && MONTHS[+m[2] - 1] ? `${MONTHS[+m[2] - 1]} ${+m[3]}` : date;
}

/** "2026-11-24" → "Nov 24, 2026". */
export function longDate(date: string): string {
  const m = ISO.exec(date);
  return m && MONTHS[+m[2] - 1] ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : date;
}

/* ----------------------------------------------------------------- scales */

export interface Scale {
  lo: number;
  hi: number;
  ticks: number[];
}

const tidy = (n: number): number => +n.toFixed(10);

/**
 * A scale from `from` up past the largest value, in round steps (about `parts` of them). Ticks are `from`
 * and every step above it, except one too close to `from` to have room for its label.
 */
export function scaleFor(values: readonly number[], from: number, parts = 4): Scale {
  const max = Math.max(from, ...values.filter(Number.isFinite));
  const top = max > from ? max : from + 1;
  const step = niceStep(top - from, parts);
  const hi = Math.max(tidy(from + step), tidy(Math.ceil(tidy(top / step)) * step));
  const ticks = [from];
  for (let k = Math.floor(from / step) + 1; tidy(k * step) <= hi; k++) if (k * step - from >= 0.4 * step) ticks.push(tidy(k * step));
  return { lo: from, hi, ticks };
}

/* --------------------------------------------------------------- dumbbell */

export type DumbbellSort = "gap" | "a" | "b" | "none";

/** Which of two values is better (lower when `lowerIsBetter`, else higher) and by how much. */
export function pairGap(a: number, b: number, lowerIsBetter: boolean): { winner: "a" | "b" | "level"; by: number } {
  const by = Math.abs(a - b);
  if (by === 0) return { winner: "level", by };
  return { winner: (lowerIsBetter ? a < b : a > b) ? "a" : "b", by };
}

export interface GapOptions {
  /** The two sides' names. */
  a: string;
  b: string;
  lowerIsBetter?: boolean;
  format?: (n: number) => string;
  /** Singular and plural, e.g. ["place", "places"] (the default for lowerIsBetter). */
  unit?: readonly [string, string];
  /** The words for a missing side, e.g. (name) => `not in ${name}'s top queries`. */
  missing?: (name: string) => string;
}

export const missingDefault = (name: string): string => `not in ${name}'s data`;

/** The gap between two values in words: "Bing 3 places better", "Google 120 higher", "The same on both". */
export function gapWords(a: number | null, b: number | null, o: GapOptions): string {
  const lower = !!o.lowerIsBetter;
  const missing = o.missing ?? missingDefault;
  if (a === null && b === null) return `No value on either`;
  if (a === null) return missing(o.a);
  if (b === null) return missing(o.b);
  const gap = pairGap(a, b, lower);
  const text = (o.format ?? ((n: number) => trimmed(n)))(gap.by);
  // "0" (a gap smaller than the numbers show) reads as the same.
  if (gap.winner === "level" || !/[1-9]/.test(text)) return "The same on both";
  const unit = o.unit ?? (lower ? (["place", "places"] as const) : null);
  const name = gap.winner === "a" ? o.a : o.b;
  if (!unit) return `${name} ${text} higher`;
  return `${name} ${text} ${/^1(\.0+)?$/.test(text) ? unit[0] : unit[1]} ${lower ? "better" : "more"}`;
}

/**
 * Rows in the dumbbell's order. "gap": the biggest gaps first, then rows with one value, then rows with
 * none. "a" / "b": that side's best value first, missing ones last. "none": as given. Ties keep their order.
 */
export function sortDumbbell<T extends object>(rows: readonly T[], sort: DumbbellSort, aKey: string, bKey: string, lowerIsBetter = false): T[] {
  if (sort === "none") return [...rows];
  const better = (x: number, y: number) => (lowerIsBetter ? x - y : y - x);
  const byValue = (x: number | null, y: number | null) => (x === null ? (y === null ? 0 : 1) : y === null ? -1 : better(x, y));
  const items = rows.map((row, i) => ({ row, i, a: valueAt(row, aKey), b: valueAt(row, bKey) }));
  const kind = (it: (typeof items)[number]) => (it.a !== null && it.b !== null ? 0 : it.a !== null || it.b !== null ? 1 : 2);
  items.sort((p, q) => {
    if (sort === "a") return byValue(p.a, q.a) || p.i - q.i;
    if (sort === "b") return byValue(p.b, q.b) || p.i - q.i;
    const k = kind(p) - kind(q);
    if (k) return k;
    if (kind(p) === 0) return Math.abs(q.a! - q.b!) - Math.abs(p.a! - p.b!) || p.i - q.i;
    return byValue(p.a ?? p.b, q.a ?? q.b) || p.i - q.i;
  });
  return items.map((it) => it.row);
}

/** How many rows each side wins, how many are level, and how many have only one value. */
export function dumbbellCounts(rows: readonly object[], aKey: string, bKey: string, lowerIsBetter = false) {
  const out = { a: 0, b: 0, level: 0, onlyA: 0, onlyB: 0, neither: 0 };
  for (const row of rows) {
    const a = valueAt(row, aKey);
    const b = valueAt(row, bKey);
    if (a === null && b === null) out.neither++;
    else if (b === null) out.onlyA++;
    else if (a === null) out.onlyB++;
    else out[pairGap(a, b, lowerIsBetter).winner]++;
  }
  return out;
}

/* -------------------------------------------------------------- quadrants */

export type QuadrantKey = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
export const QUADRANTS: readonly QuadrantKey[] = ["topRight", "topLeft", "bottomRight", "bottomLeft"];

export interface QuadrantSplit {
  xSplit: number;
  ySplit: number;
  /** Lower values to the right (positions: 1 is best). */
  xReversed?: boolean;
  /** Lower values at the top. */
  yReversed?: boolean;
}

/**
 * The corner a point falls in, as drawn. A point exactly on a split line counts with the right or the top
 * side: the side the axis runs towards, which with reversed positions is the better one.
 */
export function quadrantOf(p: { x: number; y: number }, s: QuadrantSplit): QuadrantKey {
  const right = s.xReversed ? p.x <= s.xSplit : p.x >= s.xSplit;
  const top = s.yReversed ? p.y <= s.ySplit : p.y >= s.ySplit;
  return top ? (right ? "topRight" : "topLeft") : right ? "bottomRight" : "bottomLeft";
}

export function countQuadrants(points: readonly { x: number; y: number }[], s: QuadrantSplit): Record<QuadrantKey, number> {
  const out: Record<QuadrantKey, number> = { topLeft: 0, topRight: 0, bottomLeft: 0, bottomRight: 0 };
  for (const p of points) if (Number.isFinite(p.x) && Number.isFinite(p.y)) out[quadrantOf(p, s)]++;
  return out;
}

/** How far a corner's name chip sits from the plot's edges, and its height (11 px text, 1 px line, 1 px padding). */
export const CHIP_INSET = 6;
export const CHIP_H = 20;

/**
 * Where each corner's name chip goes: inside the plot, CHIP_INSET from both edges, and never wider than
 * half the plot less the insets (its text is cut short past that). Points' names are kept clear of these.
 */
export function cornerChips(texts: Record<QuadrantKey, string>, width: number, height: number): Record<QuadrantKey, Box> {
  const most = Math.max(0, width / 2 - 2 * CHIP_INSET);
  const out = {} as Record<QuadrantKey, Box>;
  for (const k of QUADRANTS) {
    const w = Math.min(most, texts[k].length * 6.2 + 16);
    const h = Math.min(CHIP_H, Math.max(0, height - 2 * CHIP_INSET));
    out[k] = { x: k.endsWith("Left") ? CHIP_INSET : width - CHIP_INSET - w, y: k.startsWith("top") ? CHIP_INSET : height - CHIP_INSET - h, w, h };
  }
  return out;
}

/* ----------------------------------------------------------------- labels */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A name to place beside a dot: the dot's centre and radius, and the name's size. */
export interface LabelAsk {
  x: number;
  y: number;
  r: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * Places names one at a time, in the order asked: each takes the first spot beside its dot (right, left,
 * above, below, the corners, then a little further out) that stays inside width × height and overlaps
 * no dot asked about, no name already placed and nothing `blocked`. null when no spot is free.
 */
export function placeLabels(asks: readonly LabelAsk[], width: number, height: number, blocked: readonly Box[] = []): (Box | null)[] {
  const taken: Box[] = [...blocked, ...asks.map((a) => ({ x: a.x - a.r, y: a.y - a.r, w: 2 * a.r, h: 2 * a.r }))];
  return asks.map(({ x, y, r, w, h }) => {
    // Dots count as squares, so a corner spot has to clear the whole square.
    const g = r + 3;
    const d = g;
    const spots: [number, number][] = [
      [x + g, y - h / 2], [x - g - w, y - h / 2], [x - w / 2, y - g - h], [x - w / 2, y + g],
      [x + d, y - d - h], [x + d, y + d], [x - d - w, y - d - h], [x - d - w, y + d],
      [x + g, y - h * 1.5], [x + g, y + h / 2], [x - g - w, y - h * 1.5], [x - g - w, y + h / 2],
      [x - w / 2, y - g - 2 * h], [x - w / 2, y + g + h],
    ];
    for (const [bx, by] of spots) {
      const box = { x: bx, y: by, w, h };
      if (bx < 0 || by < 0 || bx + w > width || by + h > height) continue;
      if (taken.some((t) => overlaps(box, t))) continue;
      taken.push(box);
      return box;
    }
    return null;
  });
}
