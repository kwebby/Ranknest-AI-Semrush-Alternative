/**
 * Whether an AI Flow canvas has anything to save, and which property the save may name.
 *
 * The canvas's state changes for many reasons that are not edits: the document loading, React Flow
 * measuring each card (and again as its editor or image arrives), a card being selected, the grid
 * re-laying generated posts, AI chat's changes being merged in. Each of those used to PUT the whole
 * document with the property selected in the app. So opening a document filed under another
 * property moved it to the selected one (its Brain node too) and marked it as just updated.
 *
 *  - A save goes out only when the document differs from what the server last had (or when the
 *    last save was never answered, so what the server has is not known).
 *  - Only a pick in the canvas's own property menu moves a document (`property`). The selection is
 *    the whole app's, not the document's: it changes on other pages too, and by itself (the first
 *    property until the list loads, another one when an account loses a property).
 *  - A document with no property is filed under the selected one by its first edit, never by being
 *    opened. That goes as `defaultProperty`, which the server uses only while the document still
 *    has none, so it can never move one.
 *
 * Pure: the canvas (FlowApp) sends exactly what canvasSave returns, and so do the tests.
 */

import { placedAtOf, samePoint, slotOf, type Point } from "@/lib/flow/layout";
import { sameJson, verOf } from "@/lib/flow/merge";
import { withoutTransientImageStates } from "@/lib/flow/socialImages";
import { IGNORE_KEYS, type CanvasEdgeLike, type CanvasNodeLike } from "./live";

/** The document as the server last had it, to the canvas's knowledge (load, a save that landed, a merge). */
export interface SavedCanvas {
  /** null: nothing loaded yet. */
  name: string | null;
  /** The property it is filed under (null: none). Not the one selected in the app. */
  property: string | null;
  nodes: ReadonlyMap<string, CanvasNodeLike>;
  /** The nodes' ids in order: which card is in front of which. */
  order: readonly string[];
  edges: readonly CanvasEdgeLike[];
  /** The last save got no answer, so the server may have it: send the next one whatever it holds. */
  unconfirmed?: boolean;
}

/** The body of PUT /api/flow. */
export interface CanvasSaveBody {
  id: string;
  /** Only a name the user changed, so AI chat's rename stays. */
  name?: string;
  /** Moves the document: only what the user picked in the canvas's property menu. */
  property?: string;
  /** Files a document that has no property; never moves one that has. */
  defaultProperty?: string;
  nodes: CanvasNodeLike[];
  edges: CanvasEdgeLike[];
  /** The `data.ver` of every node last synced (lib/flow/merge). */
  known: Record<string, number>;
}

/** What React Flow keeps on a node or an edge while it is on screen. */
const VIEW_KEYS = ["measured", "selected", "dragging", "resizing"];

const sameExcept = (a: Record<string, unknown>, b: Record<string, unknown>, skip: readonly string[]): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => skip.includes(k) || sameJson(a[k], b[k]));

/** A generated post still exactly where the grid put it: the grid works its place out again on every open. */
const onGrid = (n: CanvasNodeLike): boolean => slotOf(n.data) !== null && samePoint(n.position as Point | undefined, placedAtOf(n.data));

function sameNode(a: CanvasNodeLike, b: CanvasNodeLike): boolean {
  if (a === b) return true;
  const grid = onGrid(a) && onGrid(b);
  return (
    sameExcept(a, b, [...VIEW_KEYS, "data", ...(grid ? ["position"] : [])]) &&
    sameExcept(a.data ?? {}, b.data ?? {}, [...IGNORE_KEYS, ...(grid ? ["placedAt"] : [])])
  );
}

/** Whether the canvas holds the document as it was saved (a post's queued/running image state is never saved). */
export function sameCanvas(
  local: { nodes: readonly CanvasNodeLike[]; edges: readonly CanvasEdgeLike[] },
  saved: Pick<SavedCanvas, "nodes" | "order" | "edges">,
): boolean {
  if (local.nodes.length !== saved.order.length || local.edges.length !== saved.edges.length) return false;
  const inPlace = local.nodes.every((n, i) => {
    const s = saved.nodes.get(n.id);
    if (!s || n.id !== saved.order[i]) return false;
    const [a, b] = withoutTransientImageStates([n, s]);
    return sameNode(a, b);
  });
  return inPlace && local.edges.every((e, i) => sameExcept(e, saved.edges[i], VIEW_KEYS));
}

/** What the canvas PUTs now, or null when there is nothing to save: no edit, rename or move since the last save. */
export function canvasSave(input: {
  id: string;
  name: string;
  nodes: CanvasNodeLike[];
  edges: CanvasEdgeLike[];
  saved: SavedCanvas;
  /** The property picked in the canvas's menu and not saved yet. */
  picked: string | null;
  /** The property selected in the app. */
  selected: string | null;
}): CanvasSaveBody | null {
  const { id, name, nodes, edges, saved, picked, selected } = input;
  const renamed = name !== saved.name;
  const moved = !!picked && picked !== saved.property;
  if (!renamed && !moved && !saved.unconfirmed && sameCanvas({ nodes, edges }, saved)) return null;
  const known: Record<string, number> = {};
  for (const [nid, n] of saved.nodes) known[nid] = verOf(n);
  return {
    id,
    ...(renamed ? { name } : {}),
    ...(moved ? { property: picked } : saved.property === null && selected ? { defaultProperty: selected } : {}),
    // A post's queued/running image state lives on this canvas only (the server writes the outcome).
    nodes: withoutTransientImageStates(nodes),
    edges,
    known,
  };
}
