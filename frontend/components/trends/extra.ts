/**
 * The Trends page's extra views, without the pixels: one stream of every source, newest first, and
 * the momentum map (how fast today's searches are growing). Pure, so it is tested on its own.
 * Nothing here loads anything: both views use results the page already has.
 */

import type { TrendItem, TrendSource } from "@/lib/trends/types";

export type TrendsMode = "source" | "all" | "stream" | "momentum";

export const SOURCES: { key: TrendSource; label: string }[] = [
  { key: "trends", label: "Trends" },
  { key: "news", label: "News" },
  { key: "x", label: "X" },
  { key: "youtube", label: "YouTube" },
  { key: "rss", label: "RSS" },
];

const MINUTE = 60_000;
const at = (item: TrendItem): number | null => {
  const ms = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

const GROUPS: [label: string, withinMinutes: number][] = [
  ["Last hour", 60],
  ["Last 24 hours", 24 * 60],
  ["Last 7 days", 7 * 24 * 60],
  ["Before that", Infinity],
];

/** Every dated item, newest first, in groups by age. `undated` counts the ones with no date, which have no place here. */
export function stream(items: readonly TrendItem[], now: number, limit: number): { groups: { label: string; items: TrendItem[] }[]; hidden: number; undated: number } {
  const seen = new Set<string>();
  const dated: { item: TrendItem; time: number }[] = [];
  let undated = 0;
  for (const item of items) {
    const key = `${item.source}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const time = at(item);
    if (time === null) undated += 1;
    else dated.push({ item, time });
  }
  dated.sort((a, b) => b.time - a.time);
  const shown = dated.slice(0, limit);
  const groups = GROUPS.map(([label, within], i) => ({
    label,
    items: shown
      .filter(({ time }) => {
        const age = (now - time) / MINUTE;
        return age < within && (i === 0 || age >= GROUPS[i - 1][1]);
      })
      .map(({ item }) => item),
  })).filter((g) => g.items.length > 0);
  return { groups, hidden: dated.length - shown.length, undated };
}

export interface Momentum {
  item: TrendItem;
  searches: number;
  /** Since it started trending. Never less than one, so a brand new search can't look endless. */
  hours: number;
  perHour: number;
}

/** Today's trending searches by searches an hour since each started, fastest first. */
export function momentum(items: readonly TrendItem[], now: number): Momentum[] {
  return items
    .flatMap((item) => {
      const started = at(item);
      const searches = item.metricValue ?? 0;
      if (item.source !== "trends" || started === null || !(searches > 0)) return [];
      const hours = Math.max(1, (now - started) / (60 * MINUTE));
      return [{ item, searches, hours, perHour: searches / hours }];
    })
    .sort((a, b) => b.perHour - a.perHour);
}

/** A heatmap shade, 0 to 4. Searches grow by tens and hundreds of times, so the steps do too. */
export const shadeOf = (searches: number): number => (searches >= 50_000 ? 4 : searches >= 20_000 ? 3 : searches >= 10_000 ? 2 : searches >= 2_000 ? 1 : 0);

export interface Tile {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A treemap: fills the box with one rectangle per value, its area in proportion, kept as close to
 * square as it can (squarified). Values must be above 0 and largest first.
 */
export function treemap(values: readonly number[], width: number, height: number): Tile[] {
  const total = values.reduce((sum, v) => sum + v, 0);
  if (!(total > 0) || !(width > 0) || !(height > 0)) return [];
  const areas = values.map((v) => (v / total) * width * height);
  const out: Tile[] = [];
  let box = { x: 0, y: 0, w: width, h: height };
  const worst = (row: number[], side: number): number => {
    const sum = row.reduce((a, b) => a + b, 0);
    const thick = sum / side;
    return Math.max(...row.map((a) => Math.max(thick / (a / thick), a / thick / thick)));
  };
  let from = 0;
  while (from < areas.length) {
    const side = Math.min(box.w, box.h);
    let to = from + 1;
    while (to < areas.length && worst(areas.slice(from, to + 1), side) <= worst(areas.slice(from, to), side)) to += 1;
    const row = areas.slice(from, to);
    const thick = row.reduce((a, b) => a + b, 0) / side;
    let along = 0;
    row.forEach((area, i) => {
      const length = area / thick;
      out.push(box.w >= box.h ? { index: from + i, x: box.x, y: box.y + along, w: thick, h: length } : { index: from + i, x: box.x + along, y: box.y, w: length, h: thick });
      along += length;
    });
    box = box.w >= box.h ? { x: box.x + thick, y: box.y, w: box.w - thick, h: box.h } : { x: box.x, y: box.y + thick, w: box.w, h: box.h - thick };
    from = to;
  }
  return out;
}
