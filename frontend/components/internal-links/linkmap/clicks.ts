import { inScope, type LinkMapKind, type LinkMapModel, type LinkScope } from "@/lib/internal-links/linkmap";

/**
 * The Clicks view's layout: a column for each click from the homepage, each page's box in it, and
 * the links between the boxes. Orphans stand apart, in a box of their own, and so does anything
 * else that no chain of links from the homepage reaches.
 *
 * Pure: no React, so it's tested on its own. Sizes are in CSS pixels.
 */

export const BOX_H = 42;
/** From the top of one box to the top of the next. */
export const STEP = 54;
export const BOX_W = 210;
const HOME_W = 110;
const GAP = 62;
/** Room for a column's heading. */
export const TOP = 28;
/** The furthest down a column starts. */
const MOST_DOWN = 120;
/** Room inside an island's box, around the pages in it. */
const ISLAND_TOP = 30;
const ISLAND_PAD = 10;
/** Columns drawn at most. The last one holds every page from there on. */
export const MAX_COLUMNS = 10;
/** Boxes a column starts with, and how many more "Show more" adds. */
export const COLUMN_STEP = 25;
/** Up to this many links, they're all drawn. Past it, only the one that first reaches each page. */
export const ALL_WIRES = 150;

export interface ClickBox {
  url: string;
  /** The column's key. */
  column: string;
  x: number;
  y: number;
  w: number;
}

export interface ClickColumn {
  /** "0" to "9", "orphan" or "unreachable". */
  key: string;
  label: string;
  x: number;
  w: number;
  /** Pages in it, drawn or not. */
  total: number;
  /** Pages drawn. */
  shown: number;
  /** Where "Show more" goes, when some aren't drawn. */
  moreY: number;
  /** The box drawn round it, for the two groups outside the network. */
  island?: { y: number; h: number };
}

export interface Wire {
  source: string;
  target: string;
  d: string;
}

export interface ClickLayout {
  width: number;
  height: number;
  columns: ClickColumn[];
  boxes: Map<string, ClickBox>;
  wires: Wire[];
  /** Every link between the pages drawn, or (too many to read) the first one that reaches each page. */
  mode: "all" | "first";
}

/** A link's curve, with an arrowhead where it arrives. */
export function wire(from: ClickBox, to: ClickBox): string {
  const y1 = from.y + BOX_H / 2;
  const y2 = to.y + BOX_H / 2;
  const head = (x: number, way: 1 | -1) => `M${x - 6 * way} ${y2 - 4}L${x} ${y2}L${x - 6 * way} ${y2 + 4}`;
  if (to.x > from.x + from.w) {
    const [x1, x2] = [from.x + from.w, to.x];
    const mid = (x1 + x2) / 2;
    return `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}${head(x2, 1)}`;
  }
  if (to.x + to.w < from.x) {
    const [x1, x2] = [from.x, to.x + to.w];
    const mid = (x1 + x2) / 2;
    return `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}${head(x2, -1)}`;
  }
  // The same column: out of the right edge and back into it.
  const [x1, x2] = [from.x + from.w, to.x + to.w];
  const out = Math.max(x1, x2) + 22;
  return `M${x1} ${y1}C${out} ${y1} ${out} ${y2} ${x2} ${y2}${head(x2, -1)}`;
}

export interface ClickOptions {
  scope: LinkScope;
  hidden: ReadonlySet<LinkMapKind>;
  /** How many boxes each column may draw, by key. COLUMN_STEP when it isn't listed. */
  limits?: Readonly<Record<string, number>>;
  /** Pages that always get a box, unless their kind is hidden (the selected one, the path to it). */
  pins?: readonly string[];
}

export function layoutClicks(model: LinkMapModel, { scope, hidden, limits = {}, pins = [] }: ClickOptions): ClickLayout {
  const pinned = new Set(pins);
  const groups = new Map<string, string[]>();
  for (const url of model.order) {
    const { kind, depth } = model.pages.get(url)!;
    if (hidden.has(kind)) continue;
    const key = kind === "orphan" ? "orphan" : depth === null ? "unreachable" : String(Math.min(depth, MAX_COLUMNS - 1));
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(url);
  }
  const clicks = (n: number) => (n === 0 ? "Homepage" : n === MAX_COLUMNS - 1 && model.maxDepth > n ? `${n}+ clicks` : `${n} click${n === 1 ? "" : "s"}`);
  const networkKeys = [...groups.keys()].filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));

  /** The strongest pages first, as `model.order` has them, then any pinned ones past the limit. */
  const drawn = (key: string): string[] => {
    const all = groups.get(key) ?? [];
    const limit = Math.max(1, limits[key] ?? COLUMN_STEP);
    return all.filter((url, i) => i < limit || pinned.has(url));
  };
  const shown = new Map([...groups.keys()].map((key) => [key, drawn(key)]));
  /** A column's height, with its "Show more" row. */
  const tall = (key: string) => {
    const n = shown.get(key)!.length;
    return n * STEP - (STEP - BOX_H) + (n < groups.get(key)!.length ? STEP - 8 : 0);
  };
  const height = Math.max(BOX_H, ...networkKeys.map(tall));

  const boxes = new Map<string, ClickBox>();
  const columns: ClickColumn[] = [];
  let x = 0;
  for (const key of networkKeys) {
    const urls = shown.get(key)!;
    const w = key === "0" ? HOME_W : BOX_W;
    // Centred, but never so far down a tall layout that a short column (the homepage) starts out of view.
    const start = TOP + Math.min((height - tall(key)) / 2, MOST_DOWN);
    urls.forEach((url, i) => boxes.set(url, { url, column: key, x, y: start + i * STEP, w }));
    columns.push({ key, label: clicks(Number(key)), x, w, total: groups.get(key)!.length, shown: urls.length, moreY: start + urls.length * STEP });
    x += w + GAP;
  }
  let bottom = TOP + height;
  let islandY = TOP;
  for (const key of ["orphan", "unreachable"]) {
    if (!groups.has(key)) continue;
    const urls = shown.get(key)!;
    const w = BOX_W;
    const h = ISLAND_TOP + tall(key) + ISLAND_PAD;
    urls.forEach((url, i) => boxes.set(url, { url, column: key, x: x + ISLAND_PAD, y: islandY + ISLAND_TOP + i * STEP, w }));
    columns.push({
      key,
      label: key === "orphan" ? "No page links to these in its text" : "Not reachable from home",
      x,
      w: w + ISLAND_PAD * 2,
      total: groups.get(key)!.length,
      shown: urls.length,
      moreY: islandY + ISLAND_TOP + urls.length * STEP,
      island: { y: islandY, h },
    });
    islandY += h + 16;
    bottom = Math.max(bottom, islandY - 16);
  }
  const width = Math.max(...columns.map((c) => c.x + c.w), HOME_W) + 24;

  // One line for each pair of pages, whatever the number of links between them.
  const pairs = new Map<string, Wire>();
  for (const url of boxes.keys()) {
    for (const e of model.outbound.get(url) ?? []) {
      if (e.source === e.target || !inScope(e, scope) || !boxes.has(e.target)) continue;
      const key = `${e.source}\n${e.target}`;
      if (!pairs.has(key)) pairs.set(key, { source: e.source, target: e.target, d: "" });
    }
  }
  const mode = pairs.size <= ALL_WIRES ? "all" : "first";
  const first = new Map<string, Wire>();
  if (mode === "first") {
    for (const pair of pairs.values()) {
      const from = model.pages.get(pair.source)!.depth;
      const to = model.pages.get(pair.target)!.depth;
      if (from !== null && to === from + 1 && !first.has(pair.target)) first.set(pair.target, pair);
    }
  }
  const wires = [...(mode === "all" ? pairs : first).values()].map((w) => ({ ...w, d: wire(boxes.get(w.source)!, boxes.get(w.target)!) }));
  return { width, height: bottom + 8, columns, boxes, wires, mode };
}

/** Every link between a page and the other pages drawn. */
export function wiresOf(model: LinkMapModel, layout: ClickLayout, url: string, scope: LinkScope): Wire[] {
  const out = new Map<string, Wire>();
  for (const e of [...(model.inbound.get(url) ?? []), ...(model.outbound.get(url) ?? [])]) {
    const from = layout.boxes.get(e.source);
    const to = layout.boxes.get(e.target);
    if (!from || !to || from === to || !inScope(e, scope)) continue;
    out.set(`${e.source}\n${e.target}`, { source: e.source, target: e.target, d: wire(from, to) });
  }
  return [...out.values()];
}

/** The lines along a path of pages. */
export function wiresAlong(layout: ClickLayout, path: readonly string[]): Wire[] {
  return path.slice(1).flatMap((target, i) => {
    const from = layout.boxes.get(path[i]);
    const to = layout.boxes.get(target);
    return from && to ? [{ source: path[i], target, d: wire(from, to) }] : [];
  });
}
