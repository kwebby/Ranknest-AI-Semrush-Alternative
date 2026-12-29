/**
 * Freehand geometry for the planner's pen, highlighter and eraser — and for AI Flow's DrawNode,
 * which renders every stroke through `smoothPath`.
 *
 * A raw pointer stroke is one point per pointermove: hundreds of points for a signature, all of
 * them stored and re-sent on every save. `simplify` (Ramer–Douglas–Peucker) keeps only the
 * points that change the shape by more than ε, and `smoothPath` draws quadratic curves through
 * the midpoints of what is left, so the stroke reads as ink rather than a polyline.
 *
 * The eraser is an OBJECT eraser, like Excalidraw's and FigJam's: whatever the eraser's path
 * passes within `radius` of goes, whole. Strokes are tested against their own polyline, other
 * items against their bounding box.
 *
 * Pure — no React, no DOM — so it is tested on its own.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Distance from `p` to the segment a–b. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const orient = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Whether segments p1–p2 and q1–q2 cross (touching counts). */
export function segmentsIntersect(p1: Pt, p2: Pt, q1: Pt, q2: Pt): boolean {
  const d1 = orient(q1, q2, p1);
  const d2 = orient(q1, q2, p2);
  const d3 = orient(p1, p2, q1);
  const d4 = orient(p1, p2, q2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  // Collinear or touching: an endpoint lies on the other segment.
  return (
    (d1 === 0 && distToSegment(p1, q1, q2) === 0) ||
    (d2 === 0 && distToSegment(p2, q1, q2) === 0) ||
    (d3 === 0 && distToSegment(q1, p1, p2) === 0) ||
    (d4 === 0 && distToSegment(q2, p1, p2) === 0)
  );
}

/** Shortest distance between segments p1–p2 and q1–q2 (0 when they cross). */
export function segmentDistance(p1: Pt, p2: Pt, q1: Pt, q2: Pt): number {
  if (segmentsIntersect(p1, p2, q1, q2)) return 0;
  return Math.min(distToSegment(p1, q1, q2), distToSegment(p2, q1, q2), distToSegment(q1, p1, p2), distToSegment(q2, p1, p2));
}

/** Drop consecutive duplicates — a stationary pointer reports the same point many times. */
function dedupe(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) out.push(p);
  }
  return out;
}

/**
 * Ramer–Douglas–Peucker. Iterative, because a long stroke recursing point by point can exhaust
 * the stack. Always keeps the first and last point.
 */
export function simplify(points: Pt[], epsilon: number): Pt[] {
  const pts = dedupe(points);
  if (pts.length <= 2 || !(epsilon > 0)) return pts;
  const last = pts.length - 1;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[last] = 1;
  const stack: [number, number][] = [[0, last]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let max = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i], pts[a], pts[b]);
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (index > 0 && max > epsilon) {
      keep[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/**
 * An SVG path through `points`: quadratic curves with each point as the control and the
 * midpoints as the joins, so corners round off without drifting from what was drawn. One point
 * (a tap) becomes a dot — a tenth-of-a-unit segment that round caps draw as a circle.
 */
export function smoothPath(points: readonly Pt[] | null | undefined): string {
  const pts = points ?? [];
  if (!pts.length) return "";
  const f = (p: Pt) => `${round1(p.x)} ${round1(p.y)}`;
  const first = pts[0];
  if (pts.length === 1) return `M ${f(first)} L ${round1(first.x + 0.1)} ${round1(first.y)}`;
  if (pts.length === 2) return `M ${f(first)} L ${f(pts[1])}`;
  let d = `M ${f(first)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    d += ` Q ${f(p)} ${round1((p.x + next.x) / 2)} ${round1((p.y + next.y) / 2)}`;
  }
  return `${d} L ${f(pts[pts.length - 1])}`;
}

/**
 * A finished stroke in canvas coordinates → what a `draw` node stores: its top-left position,
 * points local to that corner (one decimal, which is sub-pixel at any zoom the board allows)
 * and the box. The padding keeps a thick highlighter's round caps inside the node's own box,
 * so selection rings and the eraser's box test match what is drawn.
 */
export function normalizeStroke(points: Pt[], strokeWidth: number): { position: Pt; points: Pt[]; w: number; h: number } {
  const pad = Math.ceil(strokeWidth / 2) + 4;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!points.length) return { position: { x: 0, y: 0 }, points: [], w: 1, h: 1 };
  const x0 = Math.floor(minX - pad);
  const y0 = Math.floor(minY - pad);
  return {
    position: { x: x0, y: y0 },
    points: points.map((p) => ({ x: round1(p.x - x0), y: round1(p.y - y0) })),
    w: Math.ceil(maxX + pad) - x0,
    h: Math.ceil(maxY + pad) - y0,
  };
}

/** Whether the segment a–b passes within `radius` of any segment of `poly` (offset by `at`). */
export function segmentHitsPolyline(a: Pt, b: Pt, poly: readonly Pt[], at: Pt, radius: number): boolean {
  if (!poly.length) return false;
  if (poly.length === 1) return distToSegment({ x: poly[0].x + at.x, y: poly[0].y + at.y }, a, b) <= radius;
  let prev = { x: poly[0].x + at.x, y: poly[0].y + at.y };
  for (let i = 1; i < poly.length; i++) {
    const cur = { x: poly[i].x + at.x, y: poly[i].y + at.y };
    if (segmentDistance(a, b, prev, cur) <= radius) return true;
    prev = cur;
  }
  return false;
}

/** Whether the segment a–b passes within `radius` of the rectangle (or through it). */
export function segmentHitsRect(a: Pt, b: Pt, rect: Rect, radius: number): boolean {
  const r = { x: rect.x - radius, y: rect.y - radius, w: rect.w + radius * 2, h: rect.h + radius * 2 };
  const inside = (p: Pt) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  if (inside(a) || inside(b)) return true;
  const tl = { x: r.x, y: r.y };
  const tr = { x: r.x + r.w, y: r.y };
  const br = { x: r.x + r.w, y: r.y + r.h };
  const bl = { x: r.x, y: r.y + r.h };
  return (
    segmentsIntersect(a, b, tl, tr) ||
    segmentsIntersect(a, b, tr, br) ||
    segmentsIntersect(a, b, br, bl) ||
    segmentsIntersect(a, b, bl, tl)
  );
}

/** Cheap pre-check: can segment a–b come within `radius` of `rect` at all? */
export function segmentNearRect(a: Pt, b: Pt, rect: Rect, radius: number): boolean {
  return !(
    Math.max(a.x, b.x) < rect.x - radius ||
    Math.min(a.x, b.x) > rect.x + rect.w + radius ||
    Math.max(a.y, b.y) < rect.y - radius ||
    Math.min(a.y, b.y) > rect.y + rect.h + radius
  );
}
