import type { PromptCategory } from "@/lib/geo/types";
import { rowsOf, volumeText, type Row } from "./model";
import type { Measure } from "./useBox";

/**
 * Where everything goes on Prompt Research's treemap: a box for each category and a tile in it for each
 * prompt, with areas in proportion to AI search volume. A label is shown only when all of it fits its
 * tile, otherwise it's left out (never cut short), and pointing at the tile or tabbing to it shows it.
 *
 * No React and no DOM, so it can be tested by itself: the caller says how wide text is.
 */

/** The height of a category's heading, and the space between tiles. */
export const HEAD = 20;
export const GAP = 3;
/** A tile smaller than this is too small to press, so it joins its category's "more" tile. */
export const MIN_AREA = 420;

/** What a prompt's tile shows: the label with its volume under it, both at the small size on the same lines, only the label, or nothing. */
export type Fit = "large" | "small" | "label" | "none";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MapCategory extends Box {
  name: string;
  count: number;
  volume: number;
  /** Its heading: the name and volume, only the name, no words because the name doesn't fit, or no heading at all. */
  heading: "full" | "name" | "blank" | "none";
}

export interface MapTile extends Box {
  key: string;
  category: string;
  /** One prompt, or the category's smallest ones together, biggest first. */
  rows: Row[];
  fit: Fit;
}

export interface PromptMap {
  categories: MapCategory[];
  tiles: MapTile[];
  /** No prompt has a volume, so every tile is the same size. */
  equal: boolean;
  /** Prompts left off because they have no volume. They're in the table. */
  missing: number;
}

interface Part<T> {
  item: T;
  size: number;
}
type Placed<T> = Part<T> & Box;

/** Ways to cut a box up. Each gives its tiles a different shape, some of which fit the words better. */
const CUTS = [1, 0.4, 0.6, 0.8, 1.3, 1.7, 2.4];

/** A squarified treemap. `bias` is how wide a box must be, against its height, to be cut from the left. */
export function cut<T>(parts: readonly Part<T>[], box: Box, bias = 1): Placed<T>[] {
  const out: Placed<T>[] = [];
  let { x, y, w, h } = box;
  let rest = parts.filter((p) => p.size > 0).sort((a, b) => b.size - a.size);
  let left = rest.reduce((sum, p) => sum + p.size, 0);
  if (w <= 0 || h <= 0) return out;
  while (rest.length) {
    const fromLeft = w >= h * bias;
    const side = fromLeft ? h : w;
    const scale = (w * h) / left;
    let row: Part<T>[] = [];
    let sum = 0;
    let best = Infinity;
    for (const part of rest) {
      const next = [...row, part];
      const depth = ((sum + part.size) * scale) / side;
      const worst = Math.max(...next.map((p) => {
        const along = (p.size * scale) / depth;
        return Math.max(along / depth, depth / along);
      }));
      if (worst > best) break;
      row = next;
      sum += part.size;
      best = worst;
    }
    const depth = (sum * scale) / side;
    let at = 0;
    for (const part of row) {
      const along = (part.size * scale) / depth;
      out.push({ ...part, x: fromLeft ? x : x + at, y: fromLeft ? y + at : y, w: fromLeft ? depth : along, h: fromLeft ? along : depth });
      at += along;
    }
    if (fromLeft) {
      x += depth;
      w -= depth;
    } else {
      y += depth;
      h -= depth;
    }
    left -= sum;
    rest = rest.slice(row.length);
  }
  return out;
}

/** How many lines a label takes, with its figure after it if there is one. Infinity when a word is wider than the line. */
export function linesOf(text: string, figure: string, size: 11 | 13, room: number, measure: Measure): number {
  const space = measure(" ", size, 400);
  let lines = 1;
  let used = 0;
  const words: [string, 400 | 500][] = text.split(/\s+/).map((w) => [w, 400]);
  if (figure) words.push([figure, 500]);
  for (const [word, weight] of words) {
    const width = measure(word, size, weight);
    if (width > room) return Infinity;
    if (used && used + space + width > room) {
      lines += 1;
      used = width;
    } else used += (used ? space : 0) + width;
  }
  return lines;
}

/**
 * How much of a label fits a tile. Its border and padding take 16 px of its width and 10 px of its
 * height, and one more pixel of width stays free, so rounding can't add a line.
 */
export function fitOf(label: string, figure: string, tile: Box, measure: Measure): Fit {
  const room = tile.w - GAP - 17;
  const high = tile.h - GAP - 10;
  if (measure(figure, 13, 500) <= room && linesOf(label, "", 13, room, measure) * 17 + 19 <= high) return "large";
  if (linesOf(label, figure, 11, room, measure) * 13 <= high) return "small";
  return linesOf(label, "", 11, room, measure) * 13 <= high ? "label" : "none";
}

/** What a tile says: a prompt, or how many small ones it holds. */
export const labelOf = (rows: readonly Row[]): string => (rows.length === 1 ? rows[0].card.prompt : `${rows.length} more`);
export const figureOf = (rows: readonly Row[], equal: boolean): string =>
  equal ? "" : volumeText(rows.reduce((sum, r) => sum + (r.card.aiSearchVolume ?? 0), 0));

const keyOf = (category: string, rows: readonly Row[]): string => (rows.length === 1 ? rows[0].key : `${category}\n`);

/** The fewest hidden labels, then the fewest missing volumes, then no slivers. */
const costOf = (tiles: readonly MapTile[]): number =>
  tiles.reduce((sum, t) => sum + (t.fit === "none" ? 100 : t.fit === "label" ? 1 : 0) + (Math.min(t.w, t.h) < 16 ? 40 : 0), 0);

export function layoutPromptMap(categories: readonly PromptCategory[], width: number, height: number, measure: Measure): PromptMap {
  const all = rowsOf(categories);
  const equal = !all.some((r) => (r.card.aiSearchVolume ?? 0) > 0);
  const sizeOf = (row: Row) => (equal ? 1 : Math.max(0, row.card.aiSearchVolume ?? 0));
  const missing = all.filter((r) => sizeOf(r) === 0).length;
  const out: PromptMap = { categories: [], tiles: [], equal, missing };
  if (width <= 0 || height <= 0) return out;

  const groups = categories.map((category) => {
    const rows = rowsOf([category]).filter((r) => sizeOf(r) > 0);
    return { item: { category, rows }, size: rows.reduce((sum, r) => sum + sizeOf(r), 0) };
  });
  // The shape that gives the tightest category the most room.
  const roomOf = (boxes: readonly Box[]) => Math.min(...boxes.map((b) => Math.min(b.w, b.h * 1.6)));
  const box = { x: 0, y: 0, w: width, h: height };
  const boxes = CUTS.map((bias) => cut(groups, box, bias)).reduce((a, b) => (roomOf(b) > roomOf(a) + 1 ? b : a));

  for (const group of boxes) {
    const { category, rows } = group.item;
    const inner = { x: group.x, y: group.y + HEAD, w: group.w - GAP, h: group.h - HEAD - GAP };
    const volume = rows.reduce((sum, r) => sum + (r.card.aiSearchVolume ?? 0), 0);
    const place = { x: group.x, y: group.y, w: group.w, h: group.h };

    // Too small for a heading and a tile: the whole box is one tile.
    if (inner.w < 24 || inner.h < 14) {
      out.categories.push({ ...place, name: category.name, count: rows.length, volume, heading: "none" });
      out.tiles.push({ ...place, key: keyOf(category.name, rows), category: category.name, rows, fit: fitOf(labelOf(rows), figureOf(rows, equal), place, measure) });
      continue;
    }

    const room = group.w - GAP * 2 - 13;
    const name = measure(category.name, 12, 600);
    const figure = equal ? String(rows.length) : volumeText(volume);
    out.categories.push({
      ...place,
      name: category.name,
      count: rows.length,
      volume,
      heading: name + 6 + measure(figure, 11, 400) <= room ? "full" : name <= room ? "name" : "blank",
    });

    // The smallest prompts share a tile, so every tile can be pressed. If that tile would itself be too
    // small, the next smallest prompts join it.
    const scale = (inner.w * inner.h) / group.size;
    const sorted = [...rows].sort((a, b) => sizeOf(b) - sizeOf(a));
    const areaOf = (list: readonly Row[]) => list.reduce((sum, r) => sum + sizeOf(r), 0) * scale;
    let shown = sorted.filter((r) => areaOf([r]) >= MIN_AREA).length;
    if (shown < sorted.length) while (shown > 1 && (sorted.length - shown < 2 || areaOf(sorted.slice(shown)) < MIN_AREA)) shown -= 1;
    if (sorted.length - shown === 1) shown = sorted.length;
    const parts: Part<Row[]>[] = sorted.slice(0, shown).map((row) => ({ item: [row], size: sizeOf(row) }));
    const small = sorted.slice(shown);
    if (small.length) parts.push({ item: small, size: small.reduce((sum, r) => sum + sizeOf(r), 0) });

    const arranged = CUTS.map((bias) =>
      cut(parts, inner, bias).map(
        (p): MapTile => ({
          x: p.x,
          y: p.y,
          w: p.w,
          h: p.h,
          key: keyOf(category.name, p.item),
          category: category.name,
          rows: p.item,
          fit: fitOf(labelOf(p.item), figureOf(p.item, equal), p, measure),
        }),
      ),
    );
    out.tiles.push(...arranged.reduce((a, b) => (costOf(b) < costOf(a) ? b : a)));
  }
  return out;
}
