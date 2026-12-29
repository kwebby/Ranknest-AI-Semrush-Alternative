import { OTHER, PALETTE } from "@/components/charts/Viz";

/** The maths behind Competitor Analysis' charts, with no React, so it can be tested. */

/* ---------------------------------------------------------------- colours */

/**
 * A colour for each site, in the order given. Only the first five get their own. The rest share the
 * "Other" colour, and the legend says so. A site keeps its colour wherever it's drawn.
 */
export function siteColors(sites: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const site of sites) if (!out.has(site)) out.set(site, PALETTE[out.size] ?? OTHER);
  return out;
}

/** A heatmap step for a position: 4 is the top three, and 0 is below 50. Null when the site doesn't rank. */
export function heatLevel(position: number | null | undefined): 0 | 1 | 2 | 3 | 4 | null {
  if (position == null) return null;
  return position <= 3 ? 4 : position <= 10 ? 3 : position <= 20 ? 2 : position <= 50 ? 1 : 0;
}

/* ------------------------------------------------------------------ scale */

export interface LogScale {
  lo: number;
  hi: number;
  /** Round numbers for the grid, from `lo` to `hi`. */
  ticks: number[];
  /** Where a value sits, from 0 to 100. */
  at: (value: number) => number;
}

const MAX_TICKS = 6;
/** Round numbers, from the closest together to the furthest apart. Each is multiplied by powers of ten. */
const ROUND = [[1, 1.5, 2, 3, 5, 7], [1, 2, 5], [1]];
/** A grid line this close to either end is left out, so their labels don't touch. */
const CLEAR = 7;

/** A log scale can't show 0 or less, so those count as 1. So does anything that isn't a number. */
const atLeastOne = (value: number) => (Number.isFinite(value) ? Math.max(1, value) : 1);

/** A log scale that holds every value, starting and ending on a round number as close to them as it can. */
export function logScale(values: readonly number[]): LogScale {
  const real = values.map(atLeastOne);
  const min = real.length ? Math.min(...real) : 1;
  const max = real.length ? Math.max(...real) : 10;
  const multiples = (round: number[]): number[] => {
    const out: number[] = [];
    for (let power = 1; power <= 1e15; power *= 10) out.push(...round.map((n) => n * power));
    return out;
  };
  const steps = multiples(ROUND[0]);
  let from = 0;
  while (steps[from + 1] <= min) from += 1;
  let to = from + 1;
  while (steps[to] < max) to += 1;
  const lo = steps[from];
  const hi = steps[to];

  const span = Math.log(hi) - Math.log(lo);
  const at = (value: number) => ((Math.log(Math.min(hi, Math.max(lo, atLeastOne(value)))) - Math.log(lo)) / span) * 100;
  const between = (round: number[]) => multiples(round).filter((t) => t > lo && t < hi && at(t) >= CLEAR && at(t) <= 100 - CLEAR);

  // The closest set that fits. Over a very wide range: powers of ten, then every second one, and so on.
  const fits = ROUND.map(between).find((inner) => inner.length + 2 <= MAX_TICKS);
  let inner = fits ?? between(ROUND[ROUND.length - 1]);
  for (let every = 2; inner.length + 2 > MAX_TICKS; every += 1) inner = between(ROUND[ROUND.length - 1]).filter((_, i) => i % every === 0);
  return { lo, hi, ticks: [lo, ...inner, hi], at };
}

/* ----------------------------------------------------------------- labels */

export type Side = "right" | "left" | "above" | "below";

export interface Dot {
  /** The dot's centre and radius, in px from the plot's top left corner. */
  x: number;
  y: number;
  r: number;
  /** How wide its name is, in px. */
  label: number;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const LINE = 18;
const GAP = 5;

/**
 * The side of its dot each name goes on, so that no name covers a dot or another name, or leaves the
 * plot. Earlier dots choose first. Null means the name fits nowhere: it shows when the dot is pointed
 * at or focused, and it's in the table.
 */
export function placeNames(dots: readonly Dot[], width: number, height: number): (Side | null)[] {
  const circles: Box[] = dots.map(({ x, y, r }) => ({ left: x - r, right: x + r, top: y - r, bottom: y + r }));
  const taken: Box[] = [];
  return dots.map(({ x, y, r, label: w }, i) => {
    const sides: [Side, Box][] = [
      ["right", { left: x + r + GAP, right: x + r + GAP + w, top: y - LINE / 2, bottom: y + LINE / 2 }],
      ["left", { left: x - r - GAP - w, right: x - r - GAP, top: y - LINE / 2, bottom: y + LINE / 2 }],
      ["above", { left: x - w / 2, right: x + w / 2, top: y - r - GAP - LINE, bottom: y - r - GAP }],
      ["below", { left: x - w / 2, right: x + w / 2, top: y + r + GAP, bottom: y + r + GAP + LINE }],
    ];
    for (const [side, box] of sides) {
      const inside = box.left >= 2 && box.right <= width - 2 && box.top >= 2 && box.bottom <= height - 2;
      if (!inside || taken.some((t) => overlaps(t, box)) || circles.some((c, j) => j !== i && overlaps(c, box))) continue;
      taken.push(box);
      return side;
    }
    return null;
  });
}
