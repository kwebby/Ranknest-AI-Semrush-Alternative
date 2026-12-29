import type { Measure } from "@/components/prompts/useBox";

/**
 * Where everything goes on the Share of Voice and sentiment chart. A label is put where it covers no
 * bubble and no other label. If there's no such place, it's left out, and pointing at its bubble or
 * tabbing to it shows everything. No React and no DOM, so it can be tested by itself.
 */

export interface ScatterPoint {
  brand: string;
  sov: number;
  sentiment: number;
  mentions: number;
  isYou: boolean;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Spot<P> {
  point: P;
  /** The bubble's middle and radius. */
  x: number;
  y: number;
  r: number;
  /** Its name, with its numbers under it when there's room. Null when neither fits. */
  label: (Box & { values: boolean }) | null;
}

export interface Scatter<P> {
  plot: Box;
  xTicks: { value: number; at: number }[];
  yTicks: { value: number; at: number }[];
  /** Leaders have this much share or more. It's halfway along the share axis, as it always was. */
  leadersFrom: number;
  /** Where the leaders' area starts across, and its lowest edge. */
  leaders: { x: number; bottom: number };
  /** The sentiment axis starts here. */
  low: number;
  spots: Spot<P>[];
}

/** Room for the axis labels, and between the plot's edge and its axes, so no bubble is cut off. */
const LEFT = 30;
const BOTTOM = 22;
const INSET = 34;
/** What a label needs: its icon, and a gap from its bubble. */
export const ICON = 20;
const AWAY = 6;
export const NAME_H = 16;
export const VALUES_H = 15;

export const valuesText = (p: ScatterPoint): string => `${p.sov}% share, sentiment ${p.sentiment}`;

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether a label covers a bubble: the nearest point of the label is closer than the bubble's edge. */
function covers(box: Box, spot: { x: number; y: number; r: number }): boolean {
  const dx = Math.max(box.x - spot.x, 0, spot.x - (box.x + box.w));
  const dy = Math.max(box.y - spot.y, 0, spot.y - (box.y + box.h));
  return dx * dx + dy * dy < (spot.r + 2) ** 2;
}

/** Sentiment from a round number below the lowest to one above the highest, at least 30 apart. */
export function sentimentAxis(values: readonly number[]): { low: number; high: number; step: number } {
  let low = Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10);
  let high = Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10);
  while (high - low < 30) {
    if (low > 0) low -= 10;
    else high += 10;
  }
  if (high - low > 50) return { low: 0, high: 100, step: 25 };
  return { low, high, step: 10 };
}

export function layoutScatter<P extends ScatterPoint>(points: readonly P[], width: number, height: number, measure: Measure, hasIcon: (brand: string) => boolean): Scatter<P> | null {
  if (!points.length || width < 200 || height < 160) return null;
  const plot = { x: LEFT, y: 4, w: width - LEFT - 2, h: height - BOTTOM - 4 };

  const most = Math.max(...points.map((p) => p.sov));
  const usual = Math.max(20, 10 * Math.ceil(most / 10));
  const xStep = usual <= 60 ? 10 : 20;
  const xMax = Math.ceil(usual / xStep) * xStep;
  const { low, high, step } = sentimentAxis(points.map((p) => p.sentiment));
  const xOf = (v: number) => plot.x + INSET + (v / xMax) * (plot.w - 2 * INSET);
  const yOf = (v: number) => plot.y + plot.h - INSET - ((v - low) / (high - low)) * (plot.h - 2 * INSET);

  const biggest = Math.max(1, ...points.map((p) => p.mentions));
  // The biggest first, so a smaller bubble is drawn over a bigger one and can still be pressed.
  const spots: Spot<P>[] = [...points]
    .sort((a, b) => b.mentions - a.mentions)
    .map((point) => ({ point, x: xOf(point.sov), y: yOf(point.sentiment), r: 9 + 19 * Math.sqrt(Math.max(0, point.mentions) / biggest), label: null }));

  const leaders = { x: xOf(usual / 2), bottom: low < 50 ? yOf(50) : plot.y + plot.h };
  const taken: Box[] = [{ x: leaders.x, y: plot.y, w: measure("Leaders", 11, 500) + 16, h: 20 }];
  const inside = (b: Box) => b.x >= plot.x + 2 && b.x + b.w <= plot.x + plot.w - 2 && b.y >= plot.y + 1 && b.y + b.h <= plot.y + plot.h - 1;

  // Yours first, then the biggest, so those are the ones that keep their labels.
  for (const spot of [...spots].sort((a, b) => Number(b.point.isYou) - Number(a.point.isYou))) {
    const name = measure(spot.point.brand, 12, 600) + (hasIcon(spot.point.brand) ? ICON : 0) + 2;
    const both = Math.max(name, measure(valuesText(spot.point), 11, 400) + 2);
    for (const values of [true, false]) {
      const w = values ? both : name;
      const h = values ? NAME_H + VALUES_H : NAME_H;
      const { x, y, r } = spot;
      // Beside it, then above or below it, moved in from the edge when it would go past it.
      const over = Math.max(plot.x + 4, Math.min(plot.x + plot.w - 4 - w, x - w / 2));
      const places: Box[] = [
        { x: x + r + AWAY, y: y - h / 2, w, h },
        { x: x - r - AWAY - w, y: y - h / 2, w, h },
        { x: over, y: y - r - AWAY - h, w, h },
        { x: over, y: y + r + AWAY, w, h },
      ];
      const free = places.find((b) => inside(b) && !taken.some((t) => overlaps(b, t)) && !spots.some((s) => covers(b, s)));
      if (!free) continue;
      spot.label = { ...free, values };
      taken.push(free);
      break;
    }
  }

  const ticks = (from: number, to: number, by: number, at: (v: number) => number) => {
    const out: { value: number; at: number }[] = [];
    for (let value = from; value <= to + 1e-9; value += by) out.push({ value, at: at(value) });
    return out;
  };
  return { plot, xTicks: ticks(0, xMax, xStep, xOf), yTicks: ticks(low, high, step, yOf), leadersFrom: usual / 2, leaders, low, spots };
}
