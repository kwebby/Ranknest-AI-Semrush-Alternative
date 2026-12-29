import type { Edge, EdgeMarker, Node } from "@xyflow/react";
import {
  dayAt,
  type PlannerEdgeData,
  type PlannerItemRecord,
  type PlannerPage,
  type PlannerSaveBody,
  type TemplateLayout,
} from "@/lib/planner/types";
import { segmentHitsPolyline, segmentHitsRect, segmentNearRect, type Pt, type Rect } from "./freehand";

/**
 * The board's nodes and edges ⇄ planner_items records, the diff the autosave sends and the
 * saver that sends it, plus the board's pure geometry (layering, align, eraser hits, where a
 * moved item lands on its new day).
 *
 * A record's `data` is the xyflow node (or edge) itself minus what is transient or derived:
 * selection and drag state, the measured size, and the flags `decorateNode` recomputes from the
 * item's own data (a locked item is not draggable; a highlighter stroke blends). Storing only
 * the source of truth means a change to how items are decorated never shows up as an edit.
 *
 * The server orders a page's rows by the node's `zIndex`, then creation — array position is not
 * stored — so layering is always expressed as zIndex (bringToFront / sendToBack below).
 *
 * No React, no DOM, no xyflow runtime (the saver is handed its `send`; the board owns the
 * debounce), so all of it is tested with jiti — the saver against a scratch database.
 */

export const CALENDAR_ID = "__calendar";

export type PlannerNode = Node<Record<string, unknown>>;
export type PlannerEdge = Edge<PlannerEdgeData>;

/** What a node carries that is UI state or derived — never stored, never diffed. */
const TRANSIENT_NODE_KEYS = new Set([
  "selected",
  "dragging",
  "measured",
  "resizing",
  "draggable",
  "deletable",
  "selectable",
  "connectable",
  "focusable",
  "className",
  "style",
  "internals",
]);

/** Kinds the eraser may take away. Notes, documents and pictures are only ever deleted on purpose. */
export const ERASABLE_KINDS = new Set(["draw", "sticker", "logo", "icon", "shape", "text"]);

/** Footprint of a node that has not been measured yet, by type (the defaults the board creates). */
export const DEFAULT_SIZE: Record<string, { w: number; h: number }> = {
  note: { w: 280, h: 160 },
  sticker: { w: 88, h: 88 },
  logo: { w: 72, h: 72 },
  doc: { w: 320, h: 220 },
  image: { w: 280, h: 200 },
  sticky: { w: 190, h: 190 },
  text: { w: 240, h: 40 },
  shape: { w: 160, h: 130 },
  icon: { w: 64, h: 64 },
  draw: { w: 1, h: 1 },
};

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

/** A node's box size: measured when rendered, else what it asked for, else its type's default. */
export function nodeSize(node: PlannerNode): { w: number; h: number } {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const def = DEFAULT_SIZE[node.type ?? ""] ?? { w: 120, h: 120 };
  return {
    w: num(node.measured?.width) ?? num(node.width) ?? num(data.w) ?? def.w,
    h: num(node.measured?.height) ?? num(node.height) ?? num(data.h) ?? def.h,
  };
}

export function nodeRect(node: PlannerNode): { x: number; y: number; w: number; h: number } {
  const { w, h } = nodeSize(node);
  return { x: node.position?.x ?? 0, y: node.position?.y ?? 0, w, h };
}

/**
 * How far in from an item's top-left corner its day is read: about where a note's first line
 * starts. An item smaller than twice this is read at its centre. Anything at least that big reads
 * at the same point whatever its size, so measuring a node never files it under another day.
 */
const DAY_INSET = 32;

/**
 * The local day an item belongs to. A day page owns everything on it. On a month or week page it
 * is the cell under a point just inside the item's top-left corner, because that is where it was
 * put and where it reads from. Not its centre: a note grows downward with its text (up to 520
 * units, and a month cell is 230), so the centre of a long checklist lands a row — a week — later,
 * or on no day at all in the last row, without the user moving anything.
 *
 * An item whose corner is off the grid (hanging over the weekday row, the title band or the
 * page's edge) is read at the nearest point of it that is on the grid; one entirely off it has
 * no day.
 */
export function nodeDay(node: PlannerNode, page: PlannerPage, layout: TemplateLayout): string | null {
  if (page.view === "day") return page.key;
  const r = nodeRect(node);
  const x = r.x + Math.min(r.w / 2, DAY_INSET);
  const y = r.y + Math.min(r.h / 2, DAY_INSET);
  const day = dayAt(page, layout, x, y);
  if (day || !layout.cells.length) return day;

  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const c of layout.cells) {
    left = Math.min(left, c.x);
    top = Math.min(top, c.y);
    right = Math.max(right, c.x + c.w);
    bottom = Math.max(bottom, c.y + c.h);
  }
  // The part of the item that lies on the grid, and the anchor pulled into it.
  const x0 = Math.max(r.x, left);
  const x1 = Math.min(r.x + r.w, right);
  const y0 = Math.max(r.y, top);
  const y1 = Math.min(r.y + r.h, bottom);
  if (x0 >= x1 || y0 >= y1) return null;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi - 0.5));
  return dayAt(page, layout, clamp(x, x0, x1), clamp(y, y0, y1));
}

/** A node as stored. */
export function nodeToRecord(node: PlannerNode, page: PlannerPage, layout: TemplateLayout): PlannerItemRecord {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (!TRANSIENT_NODE_KEYS.has(key) && value !== undefined) data[key] = value;
  }
  return { id: node.id, page: page.id, kind: node.type ?? "default", day: nodeDay(node, page, layout), data };
}

/**
 * An edge as stored — an explicit whitelist, because xyflow and the board hang derived things on
 * edges (markers, animation, handle ids the floating edge ignores).
 */
export function edgeToRecord(edge: PlannerEdge, page: PlannerPage): PlannerItemRecord {
  const data: Record<string, unknown> = {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: "floating",
    data: edge.data ?? {},
  };
  if (typeof edge.zIndex === "number") data.zIndex = edge.zIndex;
  return { id: edge.id, page: page.id, kind: "edge", day: null, data };
}

export function toRecords(
  nodes: PlannerNode[],
  edges: PlannerEdge[],
  page: PlannerPage,
  layout: TemplateLayout,
): PlannerItemRecord[] {
  const out: PlannerItemRecord[] = [];
  for (const n of nodes) if (n.id !== CALENDAR_ID) out.push(nodeToRecord(n, page, layout));
  for (const e of edges) out.push(edgeToRecord(e, page));
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/* ------------------------------------------------------------------ decoration */

/**
 * Derived node flags, recomputed whenever a node is created, loaded or its data changes:
 *  - locked → not draggable and not deletable (still selectable, so the lock badge and the
 *    menu can unlock it — the Miro/Figma model, not Excalidraw's unreachable lock);
 *  - draw → the wrapper ignores the pointer so only the stroke itself is clickable (its box is
 *    mostly empty, and a big box would swallow clicks meant for what is underneath);
 *  - highlighter → blends with what is under it (the class the board's stylesheet targets).
 */
export function decorateNode(node: PlannerNode): PlannerNode {
  if (node.id === CALENDAR_ID) return node;
  const data = (node.data ?? {}) as Record<string, unknown>;
  const locked = data.locked === true;
  const marker = node.type === "draw" && data.fill === "marker";
  const next: PlannerNode = { ...node, draggable: !locked, deletable: !locked };
  if (node.type === "draw") next.style = { pointerEvents: "none" };
  else delete next.style;
  if (marker) next.className = "planner-marker";
  else delete next.className;
  return next;
}

const ARROW_MARKER = (color: string): EdgeMarker => ({ type: "arrowclosed", color, width: 18, height: 18 });

/**
 * Markers follow `data.arrow` and `data.color`. The default colour is `currentColor`, which the
 * board's stylesheet sets on xyflow's marker <defs> from the design's --ref, so an uncoloured
 * connector's arrowhead follows the theme like its line does.
 */
export function decorateEdge(edge: PlannerEdge): PlannerEdge {
  const data: PlannerEdgeData = isObj(edge.data) ? (edge.data as PlannerEdgeData) : {};
  const arrow = data.arrow ?? "end";
  const marker = ARROW_MARKER(typeof data.color === "string" && data.color ? data.color : "currentColor");
  return {
    ...edge,
    type: "floating",
    sourceHandle: null,
    targetHandle: null,
    data,
    markerEnd: arrow === "none" ? undefined : marker,
    markerStart: arrow === "both" ? marker : undefined,
  };
}

/** A stored record back into a node or edge (null when it is not one this board can show). */
export function recordToElement(
  record: PlannerItemRecord,
): { node: PlannerNode; edge?: undefined } | { edge: PlannerEdge; node?: undefined } | null {
  const raw = isObj(record.data) ? record.data : null;
  if (!raw || typeof record.id !== "string") return null;
  if (record.kind === "edge") {
    if (typeof raw.source !== "string" || typeof raw.target !== "string") return null;
    const edge: PlannerEdge = {
      id: record.id,
      source: raw.source,
      target: raw.target,
      type: "floating",
      data: isObj(raw.data) ? (raw.data as PlannerEdgeData) : {},
    };
    if (typeof raw.zIndex === "number") edge.zIndex = raw.zIndex;
    return { edge: decorateEdge(edge) };
  }
  const position = isObj(raw.position) ? raw.position : null;
  const x = Number(position?.x);
  const y = Number(position?.y);
  const node = {
    ...raw,
    id: record.id,
    type: typeof raw.type === "string" ? raw.type : record.kind,
    position: { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 },
    data: isObj(raw.data) ? raw.data : { kind: record.kind },
  } as PlannerNode;
  return { node: decorateNode(node) };
}

/**
 * A page's records → nodes and edges. Edges whose ends are missing are dropped (a node deleted
 * on another device); they are not deleted from the database here — the board only deletes what
 * it loaded and then removed.
 */
export function recordsToElements(records: PlannerItemRecord[]): { nodes: PlannerNode[]; edges: PlannerEdge[] } {
  const nodes: PlannerNode[] = [];
  const edges: PlannerEdge[] = [];
  for (const record of records) {
    if (record.id === CALENDAR_ID) continue;
    const el = recordToElement(record);
    if (el?.node) nodes.push(el.node);
    else if (el?.edge) edges.push(el.edge);
  }
  const ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
}

/* ------------------------------------------------------------------ diff */

/** JSON with object keys sorted, so the same item always serialises the same way. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : stableStringify(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined && typeof obj[k] !== "function")
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/** What identifies a record's saved state: everything but its page and timestamps. */
export const recordKey = (r: PlannerItemRecord): string => stableStringify([r.kind, r.day, r.data]);

export interface PlannerDiff {
  upserts: PlannerItemRecord[];
  deletes: string[];
}

/**
 * What changed since the last save. `saved` maps each id the board loaded or saved to its key;
 * ids the board never knew (a quick note that arrived while it was open) are never deleted.
 * `skip` holds records the server rejected, by the key they were rejected at, so an item that
 * cannot be saved is not re-sent every 700 ms until it changes.
 */
export function computeDiff(
  records: PlannerItemRecord[],
  saved: ReadonlyMap<string, string>,
  skip?: ReadonlyMap<string, string>,
): PlannerDiff {
  const seen = new Set<string>();
  const upserts: PlannerItemRecord[] = [];
  for (const r of records) {
    seen.add(r.id);
    const key = recordKey(r);
    if (saved.get(r.id) === key) continue;
    if (skip?.get(r.id) === key) continue;
    upserts.push(r);
  }
  const deletes: string[] = [];
  for (const id of saved.keys()) if (!seen.has(id)) deletes.push(id);
  return { upserts, deletes };
}

/** Split a diff into PUT-sized batches (the route takes at most 500 upserts and 500 deletes). */
export function chunkDiff(diff: PlannerDiff, size = 500): PlannerDiff[] {
  const out: PlannerDiff[] = [];
  const n = Math.max(Math.ceil(diff.upserts.length / size), Math.ceil(diff.deletes.length / size), 0);
  for (let i = 0; i < n; i++) {
    out.push({ upserts: diff.upserts.slice(i * size, (i + 1) * size), deletes: diff.deletes.slice(i * size, (i + 1) * size) });
  }
  return out;
}

/* ------------------------------------------------------------------ the saver */

export type SaveStatus = "idle" | "saving" | "saved" | "error";

export interface SendResult {
  ok: boolean;
  /** Items the server left out of an otherwise successful save (bad id, too large…). */
  rejected?: { id: string; error: string }[];
}

export interface SaverOptions {
  page: string;
  /** One PUT /api/planner. Resolves `ok: false` on any failure; never throws. */
  send: (body: PlannerSaveBody, opts: { keepalive: boolean }) => Promise<SendResult>;
  onStatus?: (status: SaveStatus, info: { rejected: string[] }) => void;
}

/**
 * The board's autosave: remembers what the server has (`saved`, id → record key), and on each
 * `save` sends only the difference between that and the board's current records, one request at
 * a time. A save asked for while one is in flight runs once more when it lands, with whatever
 * the board holds by then — never a queue of stale snapshots.
 *
 * On failure nothing is marked saved, so the next attempt (a retry, or simply the next edit)
 * sends the same difference again. Items the server rejects are parked in `skip` at the version
 * that was rejected, so they are not re-sent every 700 ms until the user changes them.
 */
export class PageSaver {
  readonly saved = new Map<string, string>();
  readonly skip = new Map<string, string>();
  status: SaveStatus = "idle";
  private running: Promise<void> | null = null;
  private again = false;

  constructor(private opts: SaverOptions) {}

  /** Records the server already holds (the loaded page, a quick note that arrived) as the baseline. */
  markSaved(records: PlannerItemRecord[]) {
    for (const r of records) {
      this.saved.set(r.id, recordKey(r));
      this.skip.delete(r.id);
    }
  }

  /** Stop tracking an id — it left this page some other way (moved to another day). */
  forget(id: string) {
    this.saved.delete(id);
    this.skip.delete(id);
  }

  diff(records: PlannerItemRecord[]): PlannerDiff {
    return computeDiff(records, this.saved, this.skip);
  }

  dirty(records: PlannerItemRecord[]): boolean {
    const d = this.diff(records);
    return d.upserts.length > 0 || d.deletes.length > 0;
  }

  setOnStatus(fn: SaverOptions["onStatus"]) {
    this.opts.onStatus = fn;
  }

  /** Resolves once no save is in flight — for work that must not race the board's own save. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private setStatus(status: SaveStatus, rejected: string[] = []) {
    this.status = status;
    this.opts.onStatus?.(status, { rejected });
  }

  /** Send what changed. `read` is called when the request is built, so it sees the latest board. */
  save(read: () => PlannerItemRecord[], { keepalive = false } = {}): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        const diff = this.diff(read());
        if (!diff.upserts.length && !diff.deletes.length) {
          if (this.status === "saving") this.setStatus("saved");
          break;
        }
        this.setStatus("saving");
        const rejected: string[] = [];
        let ok = true;
        for (const chunk of chunkDiff(diff)) {
          const res = await this.opts.send({ page: this.opts.page, upserts: chunk.upserts, deletes: chunk.deletes }, { keepalive });
          if (!res.ok) {
            ok = false;
            break;
          }
          const refused = new Set((res.rejected ?? []).map((r) => r.id));
          for (const r of chunk.upserts) {
            if (refused.has(r.id)) {
              this.skip.set(r.id, recordKey(r));
              rejected.push(r.id);
            } else {
              this.saved.set(r.id, recordKey(r));
              this.skip.delete(r.id);
            }
          }
          for (const id of chunk.deletes) this.forget(id);
        }
        this.setStatus(ok ? "saved" : "error", rejected);
        if (!ok) {
          this.again = false;
          break;
        }
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }
}

/* ------------------------------------------------------------------ layering */

const zOf = (n: { zIndex?: number }) => (typeof n.zIndex === "number" ? n.zIndex : 0);

export const isMarker = (n: PlannerNode): boolean =>
  n.type === "draw" && ((n.data ?? {}) as Record<string, unknown>).fill === "marker";

/**
 * Layering bands. The printed calendar is at -1000, highlighter strokes live in -999…-500 so
 * they always sit under ink, stickers and notes (a highlighter drawn over a note tints it rather
 * than hiding it), and every other item is at -499 or above.
 */
export const Z = { calendar: -1000, markerFloor: -999, marker: -500, itemFloor: -499 } as const;

/** zIndex that puts a node above every other item on the page. */
export function frontZ(nodes: PlannerNode[], except?: ReadonlySet<string>): number {
  let max = 0;
  for (const n of nodes) if (n.id !== CALENDAR_ID && !except?.has(n.id)) max = Math.max(max, zOf(n));
  return max + 1;
}

/**
 * zIndex that puts a node below every other item of its band: under all other ink for an item,
 * under the other highlighter strokes for a stroke — and always above the printed calendar.
 */
export function backZ(nodes: PlannerNode[], except?: ReadonlySet<string>, marker = false): number {
  let min = marker ? Z.marker + 1 : 0;
  for (const n of nodes) {
    if (n.id === CALENDAR_ID || except?.has(n.id) || isMarker(n) !== marker) continue;
    min = Math.min(min, zOf(n));
  }
  return Math.max(marker ? Z.markerFloor : Z.itemFloor, min - 1);
}

/* ------------------------------------------------------------------ align */

export type AlignHow = "left" | "center" | "right" | "top" | "middle" | "bottom";

/** New positions that line the selected nodes up on one edge or centre of their joint box. */
export function alignPositions(nodes: PlannerNode[], how: AlignHow): Map<string, Pt> {
  const out = new Map<string, Pt>();
  if (nodes.length < 2) return out;
  const rects = nodes.map((n) => ({ id: n.id, ...nodeRect(n) }));
  const left = Math.min(...rects.map((r) => r.x));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const top = Math.min(...rects.map((r) => r.y));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  for (const r of rects) {
    let { x, y } = r;
    if (how === "left") x = left;
    else if (how === "right") x = right - r.w;
    else if (how === "center") x = (left + right) / 2 - r.w / 2;
    else if (how === "top") y = top;
    else if (how === "bottom") y = bottom - r.h;
    else y = (top + bottom) / 2 - r.h / 2;
    out.set(r.id, { x: Math.round(x), y: Math.round(y) });
  }
  return out;
}

/* ------------------------------------------------------------------ copy, paste, duplicate */

/** The stored shape of a node, without transient keys — what duplicates and clipboards carry. */
export function plainNode(node: PlannerNode): PlannerNode {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) if (!TRANSIENT_NODE_KEYS.has(key) && value !== undefined) out[key] = value;
  return out as PlannerNode;
}

/**
 * Copies of `nodes` (and of the connectors running between them) with fresh ids, moved by
 * (dx, dy). Connectors to anything outside the set are left behind.
 */
export function cloneElements(
  nodes: PlannerNode[],
  edges: PlannerEdge[],
  dx: number,
  dy: number,
): { nodes: PlannerNode[]; edges: PlannerEdge[] } {
  const ids = new Map<string, string>();
  const outNodes = nodes
    .filter((n) => n.id !== CALENDAR_ID)
    .map((n) => {
      const id = newId();
      ids.set(n.id, id);
      const plain = plainNode(n);
      // A copy is for moving somewhere else, so it never starts locked.
      const data = { ...((plain.data ?? {}) as Record<string, unknown>) };
      delete data.locked;
      return decorateNode({
        ...plain,
        id,
        position: { x: Math.round((n.position?.x ?? 0) + dx), y: Math.round((n.position?.y ?? 0) + dy) },
        data,
        selected: true,
      });
    });
  const outEdges = edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) =>
      decorateEdge({
        id: newId("e"),
        source: ids.get(e.source)!,
        target: ids.get(e.target)!,
        type: "floating",
        data: { ...(e.data ?? {}) },
        selected: false,
      }),
    );
  return { nodes: outNodes, edges: outEdges };
}

/** What ⌘C puts on the system clipboard: plain JSON text, recognised by this marker on paste. */
export const CLIPBOARD_MARK = "ranknest/planner-items";

export function toClipboard(nodes: PlannerNode[], edges: PlannerEdge[]): string {
  const ids = new Set(nodes.map((n) => n.id));
  return JSON.stringify({
    type: CLIPBOARD_MARK,
    nodes: nodes.filter((n) => n.id !== CALENDAR_ID).map(plainNode),
    edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => edgeToRecord(e, { id: "" } as PlannerPage).data),
  });
}

export function fromClipboard(text: string): { nodes: PlannerNode[]; edges: PlannerEdge[] } | null {
  if (!text || text.length > 5_000_000 || !text.includes(CLIPBOARD_MARK)) return null;
  try {
    const json = JSON.parse(text) as { type?: string; nodes?: unknown[]; edges?: unknown[] };
    if (json?.type !== CLIPBOARD_MARK || !Array.isArray(json.nodes)) return null;
    const records: PlannerItemRecord[] = [];
    for (const raw of json.nodes) {
      if (isObj(raw) && typeof raw.id === "string") {
        records.push({ id: raw.id, page: "", kind: typeof raw.type === "string" ? raw.type : "note", day: null, data: raw });
      }
    }
    for (const raw of json.edges ?? []) {
      if (isObj(raw) && typeof raw.id === "string") records.push({ id: raw.id, page: "", kind: "edge", day: null, data: raw });
    }
    const out = recordsToElements(records);
    return out.nodes.length ? out : null;
  } catch {
    return null;
  }
}

/** The joint box of some nodes. */
export function boundsOf(nodes: PlannerNode[]): Rect | null {
  if (!nodes.length) return null;
  const rects = nodes.map(nodeRect);
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/* ------------------------------------------------------------------ eraser */

const isLocked = (n: PlannerNode) => ((n.data ?? {}) as Record<string, unknown>).locked === true;

/**
 * Which erasable items the eraser's segment a–b (canvas units) passes within `radius` of.
 * Locked items and notes, documents and pictures are never erased.
 */
export function eraserHits(nodes: PlannerNode[], a: Pt, b: Pt, radius: number): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.id === CALENDAR_ID || !ERASABLE_KINDS.has(n.type ?? "") || isLocked(n)) continue;
    const rect = nodeRect(n);
    if (!segmentNearRect(a, b, rect, radius)) continue;
    if (n.type === "draw") {
      const data = (n.data ?? {}) as { points?: Pt[]; strokeWidth?: number };
      const pts = Array.isArray(data.points) ? data.points : [];
      if (segmentHitsPolyline(a, b, pts, rect, radius + (Number(data.strokeWidth) || 3) / 2)) out.push(n.id);
    } else if (segmentHitsRect(a, b, rect, radius)) {
      out.push(n.id);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ moving to another day */

const overlaps = (a: Rect, b: Rect, margin = 12) =>
  a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;

/**
 * The first spot inside `area`, scanning rows top to bottom and left to right on a 24-unit grid,
 * where a box of `size` touches none of `taken`. When the area is full it goes under everything.
 */
export function freeSpot(area: Rect, size: { w: number; h: number }, taken: Rect[], step = 24): Pt {
  const pad = 24;
  for (let y = area.y + pad; y + size.h <= area.y + area.h - pad || y === area.y + pad; y += step) {
    for (let x = area.x + pad; x + size.w <= area.x + area.w - pad || x === area.x + pad; x += step) {
      const box = { x, y, w: size.w, h: size.h };
      if (!taken.some((t) => overlaps(box, t))) return { x, y };
    }
  }
  const bottom = taken.reduce((max, t) => Math.max(max, t.y + t.h), area.y);
  return { x: area.x + pad, y: bottom + pad };
}

/**
 * Where items moving to a DAY page land. From another day page they keep their places (the two
 * pages share one layout, so 10:00 stays 10:00); from a month or week page they are placed as a
 * group in the first free spot of the day's notes area, clear of what is already there.
 */
export function landingOffset(
  moving: PlannerNode[],
  existing: PlannerNode[],
  target: TemplateLayout,
  fromDayPage: boolean,
): Pt {
  if (fromDayPage || !moving.length) return { x: 0, y: 0 };
  const box = boundsOf(moving)!;
  const area = target.notes ?? { x: 0, y: target.headerHeight, w: target.width, h: target.height - target.headerHeight };
  const taken = existing.filter((n) => n.type !== "draw" && n.id !== CALENDAR_ID).map(nodeRect);
  const spot = freeSpot(area, { w: box.w, h: box.h }, taken);
  return { x: Math.round(spot.x - box.x), y: Math.round(spot.y - box.y) };
}

/** A short random id in AI Flow's style (`n_x7k2p9q`). */
export const newId = (prefix = "n"): string =>
  `${prefix}_${Math.random().toString(36).slice(2, 9)}${Math.random().toString(36).slice(2, 5)}`;

/* ------------------------------------------------------------------ reading the page again */

/** What reading the page again changes on the board (mergeReloaded). */
export interface ReloadMerge {
  /** The board's items after the merge (no printed calendar), in the board's order, newcomers last. */
  nodes: PlannerNode[];
  edges: PlannerEdge[];
  /** Ids the board had saved that the page no longer holds: deleted, or moved to another day. */
  removed: string[];
  /** Ids the page holds in another state than the board last saved or loaded. */
  updated: string[];
  /** Ids on the page the board did not have. */
  arrived: string[];
  /** The page's version of every updated or arrived item, by id. */
  fromServer: Map<string, { node: PlannerNode } | { edge: PlannerEdge }>;
}

/**
 * The board merged with its page as the server holds it now — after AI chat changed, moved or
 * deleted items on it (components/planner/live). `saved` is the saver's map of what the board
 * last saved or loaded (id → record key), so the merge can tell the server's changes from the
 * board's own:
 *  - an item the server holds as the board saved it stays as the board has it (selection and all);
 *  - one the server holds differently takes the server's version (keeping its selection);
 *  - one the board had saved that the server no longer holds goes (it was deleted or moved away);
 *  - one the board never saved (left out of a save as too large) stays;
 *  - the server's items the board did not have are added.
 * Connectors whose ends are gone go too. Call it only when the board has nothing unsaved: an item
 * the user changed and the server changed too would otherwise lose the user's edit.
 */
export function mergeReloaded(
  local: { nodes: PlannerNode[]; edges: PlannerEdge[] },
  records: PlannerItemRecord[],
  saved: ReadonlyMap<string, string>,
  page: PlannerPage,
  layout: TemplateLayout,
): ReloadMerge {
  const server = recordsToElements(records);
  const serverNodes = new Map(server.nodes.map((n) => [n.id, n]));
  const serverEdges = new Map(server.edges.map((e) => [e.id, e]));
  const removed: string[] = [];
  const updated: string[] = [];
  const fromServer: ReloadMerge["fromServer"] = new Map();

  const nodes: PlannerNode[] = [];
  const have = new Set<string>();
  for (const n of local.nodes) {
    if (n.id === CALENDAR_ID) continue;
    const s = serverNodes.get(n.id);
    have.add(n.id);
    if (!s) {
      if (saved.has(n.id)) removed.push(n.id);
      else nodes.push(n);
      continue;
    }
    if (saved.get(n.id) === recordKey(nodeToRecord(s, page, layout))) {
      nodes.push(n);
      continue;
    }
    const next = decorateNode({ ...s, selected: n.selected, ...(n.measured ? { measured: n.measured } : {}) });
    updated.push(n.id);
    fromServer.set(n.id, { node: next });
    nodes.push(next);
  }
  const arrived: string[] = [];
  for (const s of server.nodes) {
    if (have.has(s.id)) continue;
    arrived.push(s.id);
    fromServer.set(s.id, { node: s });
    nodes.push(s);
  }

  const ids = new Set(nodes.map((n) => n.id));
  const edges: PlannerEdge[] = [];
  const haveEdges = new Set<string>();
  for (const e of local.edges) {
    haveEdges.add(e.id);
    const s = serverEdges.get(e.id);
    if (!s) {
      if (saved.has(e.id)) removed.push(e.id);
      else if (ids.has(e.source) && ids.has(e.target)) edges.push(e);
      continue;
    }
    if (!ids.has(s.source) || !ids.has(s.target)) continue;
    if (saved.get(e.id) === recordKey(edgeToRecord(s, page))) {
      edges.push(e);
      continue;
    }
    const next = { ...s, selected: e.selected };
    updated.push(e.id);
    fromServer.set(e.id, { edge: next });
    edges.push(next);
  }
  for (const s of server.edges) {
    if (haveEdges.has(s.id) || !ids.has(s.source) || !ids.has(s.target)) continue;
    arrived.push(s.id);
    fromServer.set(s.id, { edge: s });
    edges.push(s);
  }
  return { nodes, edges, removed, updated, arrived, fromServer };
}

/**
 * An undo snapshot with a reload's changes applied: what the server changed or added is in every
 * step, and what it deleted or moved away is in none — undo takes back the user's own steps,
 * never AI chat's (it would bring a deleted note back, and the autosave would file it again).
 */
export function mapSnapshot<S extends { nodes: PlannerNode[]; edges: PlannerEdge[] }>(snap: S, merge: ReloadMerge): S {
  const removed = new Set(merge.removed);
  const nodeOf = (id: string) => {
    const s = merge.fromServer.get(id);
    return s && "node" in s ? s.node : null;
  };
  const edgeOf = (id: string) => {
    const s = merge.fromServer.get(id);
    return s && "edge" in s ? s.edge : null;
  };
  const nodes = snap.nodes.filter((n) => !removed.has(n.id)).map((n) => {
    const s = nodeOf(n.id);
    return s ? { ...s, selected: false } : n;
  });
  const have = new Set(nodes.map((n) => n.id));
  for (const id of merge.arrived) {
    const s = nodeOf(id);
    if (s && !have.has(id)) {
      nodes.push({ ...s, selected: false });
      have.add(id);
    }
  }
  const edges = snap.edges
    .filter((e) => !removed.has(e.id))
    .map((e) => {
      const s = edgeOf(e.id);
      return s ? { ...s, selected: false } : e;
    });
  const haveEdges = new Set(edges.map((e) => e.id));
  for (const id of merge.arrived) {
    const s = edgeOf(id);
    if (s && !haveEdges.has(id)) edges.push({ ...s, selected: false });
  }
  return { ...snap, nodes, edges: edges.filter((e) => have.has(e.source) && have.has(e.target)) };
}
