/**
 * Where the opportunity chart's labels go. Client-safe and pure.
 *
 * The best few dots get a label beside their own dot: on its right, else its left, above, below, else none
 * (the table has every keyword). A label never covers another label or another dot, and a dot that sits under a
 * better one gets no label, so a label can't be read as the other dot's.
 */

export interface Dot<T> {
  item: T;
  x: number;
  y: number;
  r: number;
  text: string;
}

export interface Label<T> {
  item: T;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  text: string;
}

/** About 6.2 px a character at 11 px Inter. */
const CHAR_W = 6.2;

/** `dots` best first; only the first `max` are labelled. `left`/`right` (and `top`/`bottom`): the plot's edges. */
export function placeLabels<T>(dots: Dot<T>[], opts: { max: number; left: number; right: number; top?: number; bottom?: number }): Label<T>[] {
  const labels: Label<T>[] = [];
  const boxes: { l: number; r: number; t: number; b: number }[] = [];
  const coversDot = (box: { l: number; r: number; t: number; b: number }, self: Dot<T>) =>
    dots.some((o) => {
      if (o === self) return false;
      const nx = Math.max(box.l, Math.min(o.x, box.r)), ny = Math.max(box.t, Math.min(o.y, box.b));
      return (nx - o.x) ** 2 + (ny - o.y) ** 2 < (o.r + 1) ** 2;
    });
  dots.slice(0, opts.max).forEach((p, i) => {
    if (dots.slice(0, i).some((o) => Math.hypot(o.x - p.x, o.y - p.y) < o.r + p.r * 0.5)) return;
    const w = p.text.length * CHAR_W;
    // Right of the dot, left of it, above it, below it: the first place that's clear.
    const spots: { anchor: Label<T>["anchor"]; x: number; y: number }[] = [
      { anchor: "start", x: p.x + p.r + 4, y: p.y + 4 },
      { anchor: "end", x: p.x - p.r - 4, y: p.y + 4 },
      { anchor: "middle", x: p.x, y: p.y - p.r - 4 },
      { anchor: "middle", x: p.x, y: p.y + p.r + 13 },
    ];
    for (const { anchor, x, y } of spots) {
      const l = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      const box = { l, r: l + w, t: y - 11, b: y + 2 };
      if (box.l < opts.left || box.r > opts.right || (opts.top !== undefined && box.t < opts.top) || (opts.bottom !== undefined && box.b > opts.bottom)) continue;
      if (boxes.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t) || coversDot(box, p)) continue;
      boxes.push(box);
      labels.push({ item: p.item, x, y, anchor, text: p.text });
      return;
    }
  });
  return labels;
}
