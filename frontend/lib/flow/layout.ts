/**
 * Where a document's generated social posts sit on the canvas: a tidy grid beside the document,
 * rows as tall as their tallest post (its text and, once it has one, its image), never on top of
 * anything else.
 *
 * Each post AI Flow or AI chat generates gets a `slot` (its cell, in the order it was made) and a
 * `placedAt` (the position it was last put at). The canvas re-lays the grid whenever a post's size
 * changes (its text arrives, an image is attached) — but only posts still exactly at `placedAt`:
 * one the user dragged is theirs, never moved again, and the grid keeps clear of it like any
 * other node. A node with no slot (an older saved canvas, anything the user made) is
 * never moved, so saved canvases open as they were.
 *
 * Pure (no React, no database): the canvas (components/flow/FlowApp), AI chat's flow_repurpose and
 * the tests share it.
 */

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export const POST_GRID = {
  cols: 3,
  /** Between columns and rows. */
  gapX: 40,
  gapY: 48,
  /** From the document's right edge (room for the wires), and past anything in the way. */
  offsetX: 100,
  /** How close another node may come to the grid. */
  margin: 24,
} as const;

/** What a post is assumed to measure before the canvas has measured it. */
export const POST_ESTIMATE = { w: 320, running: 110, text: 340, image: 320 } as const;

const POST_CELL = { w: POST_ESTIMATE.w + POST_GRID.gapX, h: POST_ESTIMATE.text + POST_GRID.gapY };

/** Within half a pixel: the post is where the grid last put it (not dragged since). */
export const samePoint = (a: Point | null | undefined, b: Point | null | undefined): boolean =>
  !!a && !!b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** A node's `data.placedAt`, when it is a point. */
export function placedAtOf(data: Record<string, unknown> | null | undefined): Point | null {
  const p = data?.placedAt as { x?: unknown; y?: unknown } | undefined;
  return p && typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
}

/** A node's `data.slot`, when it is a cell number. */
export function slotOf(data: Record<string, unknown> | null | undefined): number | null {
  const s = data?.slot;
  return typeof s === "number" && Number.isInteger(s) && s >= 0 && s < 10_000 ? s : null;
}

/**
 * Where a new post in `slot` goes before anything is measured: the grid's cell at the estimated
 * size, beside `source` (x, y, and its width). The canvas tidies it once measured.
 */
export function provisionalPostPosition(source: { x: number; y: number; w: number }, slot: number): Point {
  return {
    x: Math.round(source.x + source.w + POST_GRID.offsetX + (slot % POST_GRID.cols) * POST_CELL.w),
    y: Math.round(source.y + Math.floor(slot / POST_GRID.cols) * POST_CELL.h),
  };
}

const overlaps = (a: Box, b: { x: number; y: number; w: number; h: number }, margin: number): boolean =>
  a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;

/**
 * The grid for one document's posts. `posts` carry their slot (cells left by posts the user moved
 * away stay empty, so the rest do not shuffle); two posts claiming one slot take the next free one.
 * Returns where each post goes; obstacles (every other node) are kept clear of by moving the whole
 * grid right, past the furthest one in the way.
 */
export function postGrid(
  source: Box,
  posts: (Box & { slot: number })[],
  obstacles: Box[],
  opts: { cols?: number; gapX?: number; gapY?: number; offsetX?: number; margin?: number } = {},
): Map<string, Point> {
  const cols = opts.cols ?? POST_GRID.cols;
  const gapX = opts.gapX ?? POST_GRID.gapX;
  const gapY = opts.gapY ?? POST_GRID.gapY;
  const offsetX = opts.offsetX ?? POST_GRID.offsetX;
  const margin = opts.margin ?? POST_GRID.margin;
  const out = new Map<string, Point>();
  if (!posts.length) return out;

  // Cells: by slot, a clash pushed to the next free cell.
  const ordered = [...posts].sort((a, b) => a.slot - b.slot);
  const taken = new Set<number>();
  const cellOf = new Map<string, number>();
  for (const p of ordered) {
    let c = p.slot;
    while (taken.has(c)) c++;
    taken.add(c);
    cellOf.set(p.id, c);
  }
  const colW = Math.max(...posts.map((p) => p.w)) + gapX;
  const rowCount = Math.floor(Math.max(...cellOf.values()) / cols) + 1;
  const rowH: number[] = [];
  for (let r = 0; r < rowCount; r++) {
    const inRow = posts.filter((p) => Math.floor(cellOf.get(p.id)! / cols) === r);
    // A row everyone left is closed up.
    rowH.push(inRow.length ? Math.max(...inRow.map((p) => p.h)) + gapY : 0);
  }
  const rowTop: number[] = [];
  let acc = 0;
  for (const h of rowH) {
    rowTop.push(acc);
    acc += h;
  }
  const usedCols = Math.min(cols, Math.max(...[...cellOf.values()].map((c) => (c % cols) + 1)));
  const bounds = (x0: number, y0: number): Box => ({ id: "grid", x: x0, y: y0, w: usedCols * colW - gapX, h: Math.max(0, acc - gapY) });

  let x0 = source.x + source.w + offsetX;
  const y0 = source.y;
  for (let guard = 0; guard < 60; guard++) {
    const hit = obstacles.filter((o) => overlaps(bounds(x0, y0), o, margin));
    if (!hit.length) break;
    x0 = Math.max(...hit.map((o) => o.x + o.w)) + offsetX;
  }
  for (const p of posts) {
    const c = cellOf.get(p.id)!;
    out.set(p.id, { x: Math.round(x0 + (c % cols) * colW), y: Math.round(y0 + rowTop[Math.floor(c / cols)]) });
  }
  return out;
}

/** The first slot after every post already wired from a document (posts the user moved count too). */
export function nextSlot(slots: readonly (number | null)[]): number {
  const used = slots.filter((s): s is number => s !== null);
  return used.length ? Math.max(...used) + 1 : 0;
}

/* ───────────────────────────── stored canvases (the server's view) ───────────────────────────── */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const num = (...vals: unknown[]): number | null => {
  for (const v of vals) if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  return null;
};
/** What a saved node of each kind usually measures, when the canvas never saved its size. */
const KIND_SIZE: Record<string, { w: number; h: number }> = {
  content: { w: 380, h: 480 },
  social: { w: POST_ESTIMATE.w, h: POST_ESTIMATE.text },
  research: { w: 300, h: 220 },
  outline: { w: 300, h: 260 },
  note: { w: 240, h: 160 },
};

/** A saved node's box: the size the canvas last measured, else its data's, else its kind's usual. */
export function storedBox(node: unknown): Box | null {
  const n = obj(node);
  const id = typeof n.id === "string" ? n.id : "";
  const p = obj(n.position);
  if (!id || typeof p.x !== "number" || typeof p.y !== "number") return null;
  const d = obj(n.data);
  const m = obj(n.measured);
  const usual = KIND_SIZE[String(d.kind ?? n.type ?? "")] ?? { w: 240, h: 160 };
  return { id, x: p.x, y: p.y, w: num(m.width, n.width, d.w) ?? usual.w, h: num(m.height, n.height, d.h) ?? usual.h };
}

/**
 * Cells for `count` new posts of `sourceId` on a saved canvas (AI chat's flow_repurpose appends
 * them without the canvas): after the document's existing slots, as a grid of their own kept clear
 * of every node already there. Nothing existing moves; an open canvas tidies the whole grid once it
 * has measured them.
 */
export function placeNewPostsIn(nodes: readonly unknown[], edges: readonly unknown[], sourceId: string, count: number): { slot: number; position: Point }[] {
  const boxes = nodes.map(storedBox).filter((b): b is Box => !!b);
  const source = boxes.find((b) => b.id === sourceId);
  if (!source || count < 1) return [];
  const targets = new Set(edges.map(obj).filter((e) => e.source === sourceId).map((e) => String(e.target ?? "")));
  const base = nextSlot(nodes.map(obj).filter((n) => targets.has(String(n.id ?? ""))).map((n) => slotOf(obj(n.data))));
  const fresh = Array.from({ length: count }, (_, i) => ({ id: `new-${i}`, x: 0, y: 0, w: POST_ESTIMATE.w, h: POST_ESTIMATE.text, slot: i }));
  const grid = postGrid(source, fresh, boxes.filter((b) => b.id !== sourceId));
  return fresh.map((f, i) => ({ slot: base + i, position: grid.get(f.id)! }));
}
