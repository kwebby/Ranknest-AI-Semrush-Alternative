/** Laying out rectangles whose sizes match their values, as close to square as possible (a squarified treemap). */

export interface Box<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fills `width` by `height` with `items`, biggest first. Each one's share of the space is its `size`'s share of the total. */
export function squarify<T>(items: readonly T[], size: (item: T) => number, width: number, height: number): Box<T>[] {
  const sized = items.map((item) => ({ item, size: size(item) })).filter((i) => i.size > 0);
  const total = sized.reduce((n, i) => n + i.size, 0);
  if (!total || width <= 0 || height <= 0) return [];
  const rest = sized.sort((a, b) => b.size - a.size).map((i) => ({ item: i.item, area: (i.size / total) * width * height }));
  const out: Box<T>[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let at = 0;
  while (at < rest.length) {
    const side = Math.min(w, h);
    // Add to the row while its least square box keeps getting squarer.
    let count = 0;
    let sum = 0;
    let best = Infinity;
    while (at + count < rest.length) {
      const next = sum + rest[at + count].area;
      const thick = next / side;
      const row = rest.slice(at, at + count + 1);
      const worst = Math.max(...row.map((i) => Math.max(i.area / (thick * thick), (thick * thick) / i.area)));
      if (worst > best) break;
      best = worst;
      sum = next;
      count += 1;
    }
    const thick = sum / side;
    const upright = w >= h;
    let along = 0;
    for (const i of rest.slice(at, at + count)) {
      const length = i.area / thick;
      out.push(upright ? { item: i.item, x, y: y + along, w: thick, h: length } : { item: i.item, x: x + along, y, w: length, h: thick });
      along += length;
    }
    if (upright) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    at += count;
  }
  return out;
}

/** Below this share of the whole, an area is too small to read in the map. */
export const SMALL_SHARE = 0.025;

/** Splits areas into the ones shown one by one and the small ones shown as a single "smaller areas" box. One small area stays by itself. */
export function splitSmall<T extends { bytes: number }>(areas: readonly T[]): { large: T[]; small: T[] } {
  const used = areas.filter((a) => a.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const total = used.reduce((n, a) => n + a.bytes, 0);
  const large = used.filter((a) => a.bytes / total >= SMALL_SHARE);
  const small = used.slice(large.length);
  return small.length < 2 || !large.length ? { large: used, small: [] } : { large, small };
}
