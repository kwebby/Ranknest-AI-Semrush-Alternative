/**
 * A squarified treemap: splits a W by H box into one tile per item, each with an area in proportion to
 * its value and as close to square as possible. Give it the biggest items first. Items with no value
 * get no tile. No React and no DOM, so it can be tested by itself.
 */
export interface Tile<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function treemap<T>(items: readonly T[], value: (item: T) => number, width: number, height: number): Tile<T>[] {
  const shown = items.filter((item) => value(item) > 0);
  const total = shown.reduce((sum, item) => sum + value(item), 0);
  if (!total || width <= 0 || height <= 0) return [];

  const rest = shown.map((item) => ({ item, area: (value(item) * width * height) / total }));
  type Part = (typeof rest)[number];
  const sum = (row: Part[]) => row.reduce((s, p) => s + p.area, 0);
  /** How far from square the worst tile in a row would be. */
  const worst = (row: Part[], side: number) => {
    const s = sum(row);
    return Math.max(...row.map((p) => Math.max((side * side * p.area) / (s * s), (s * s) / (side * side * p.area))));
  };

  const out: Tile<T>[] = [];
  let x = 0, y = 0, w = width, h = height;
  let row: Part[] = [];
  const place = () => {
    const s = sum(row);
    if (w >= h) {
      const across = s / h;
      let top = y;
      for (const p of row) {
        out.push({ item: p.item, x, y: top, w: across, h: p.area / across });
        top += p.area / across;
      }
      x += across;
      w -= across;
    } else {
      const down = s / w;
      let left = x;
      for (const p of row) {
        out.push({ item: p.item, x: left, y, w: p.area / down, h: down });
        left += p.area / down;
      }
      y += down;
      h -= down;
    }
    row = [];
  };

  let i = 0;
  while (i < rest.length) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, rest[i]], side) <= worst(row, side)) {
      row.push(rest[i]);
      i += 1;
    } else place();
  }
  if (row.length) place();
  return out;
}

/**
 * The biggest items, and everything too small to draw by itself. `least` is the smallest share of the
 * whole a tile may have, and `limit` the most tiles. Whatever is left out is returned as `rest`, so the
 * caller can draw it as one tile and the areas still add up to the total.
 */
export function splitSmall<T>(items: readonly T[], value: (item: T) => number, limit: number, least = 0.004): { shown: T[]; rest: T[] } {
  const sorted = items.filter((item) => value(item) > 0).sort((a, b) => value(b) - value(a));
  const total = sorted.reduce((sum, item) => sum + value(item), 0);
  let n = 0;
  while (n < sorted.length && n < limit && value(sorted[n]) >= least * total) n += 1;
  // A single small item is better drawn than called "1 smaller".
  if (n === sorted.length - 1 && n < limit) n += 1;
  return { shown: sorted.slice(0, n), rest: sorted.slice(n) };
}
