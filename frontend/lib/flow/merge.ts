/**
 * Who wins when two writers change the same AI Flow canvas: the open canvas (a whole-document PUT
 * on a 2.5 s debounce) and everything that changes ONE node from outside it — AI chat's flow tools,
 * the Planner's document overlay (both through patchFlowNode) and AI chat's repurpose / research
 * (appendFlowNodes).
 *
 * Every write from outside the canvas stamps the node it touched with `data.ver`, one more than
 * the node had (lib/flow/store.ts). The canvas sends its nodes back with the `ver` it loaded them
 * at, so the server can tell a stale copy from a newer one:
 *  - a node the canvas sends with a lower `ver` than the stored one is a copy from before that
 *    write: the stored content stays (the canvas keeps only its layout — where the user moved
 *    it), and the node is reported back as `kept` so the canvas reads it again;
 *  - a stored node the canvas did not send was deleted on the canvas only when the canvas had
 *    seen that version of it (`known`: the `ver` of every node it last synced). One it never saw
 *    — appended by AI chat after it loaded, or changed since — stays, and is `kept` too.
 *
 * No React and no database: the store runs mergeCanvasSave inside its transaction, the canvas and
 * the tests import the same helpers.
 */

export type FlowNodeLike = Record<string, unknown>;
export type FlowEdgeLike = Record<string, unknown>;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A node's id as stored ("" when it has none). */
export const nodeIdOf = (node: unknown): string => (isObj(node) && typeof node.id === "string" ? node.id : "");

/** The node's version: how many times something outside the canvas changed it (0: never). */
export function verOf(node: unknown): number {
  const data = isObj(node) ? node.data : null;
  const v = isObj(data) ? data.ver : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export interface KeptNode {
  id: string;
  /** The stored version that won. */
  ver: number;
}

export interface CanvasSaveMerge {
  nodes: FlowNodeLike[];
  edges: FlowEdgeLike[];
  /** Nodes whose stored version won over (or was missing from) the canvas's copy. */
  kept: KeptNode[];
}

/**
 * The document a canvas save writes: the canvas's nodes and edges, except where something outside
 * the canvas changed a node after the canvas last saw it. `known` null (a canvas that does not say
 * what it has seen) keeps the old rule for missing nodes: absent means deleted.
 */
export function mergeCanvasSave(
  stored: { nodes: unknown; edges: unknown },
  incoming: { nodes: FlowNodeLike[]; edges: FlowEdgeLike[] },
  known: Record<string, number> | null,
): CanvasSaveMerge {
  const storedNodes = Array.isArray(stored.nodes) ? (stored.nodes.filter(isObj) as FlowNodeLike[]) : [];
  const storedEdges = Array.isArray(stored.edges) ? (stored.edges.filter(isObj) as FlowEdgeLike[]) : [];
  const byId = new Map<string, FlowNodeLike>();
  for (const n of storedNodes) {
    const id = nodeIdOf(n);
    if (id) byId.set(id, n);
  }
  const kept: KeptNode[] = [];
  const sent = new Set<string>();

  const nodes = incoming.nodes.map((n) => {
    const id = nodeIdOf(n);
    if (id) sent.add(id);
    const s = id ? byId.get(id) : undefined;
    if (!s) return n;
    const ver = verOf(s);
    if (ver <= verOf(n)) return n;
    kept.push({ id, ver });
    // The stored words, the canvas's layout: AI chat never moves a node, the user may have.
    return { ...n, data: s.data };
  });

  // Nodes the canvas did not send: deleted there, or never seen there.
  const restored = new Set<string>();
  if (known) {
    for (const s of storedNodes) {
      const id = nodeIdOf(s);
      if (!id || sent.has(id)) continue;
      const seen = Object.hasOwn(known, id) ? known[id] : undefined;
      const ver = verOf(s);
      if (seen !== undefined && ver <= seen) continue;
      nodes.push(s);
      restored.add(id);
      kept.push({ id, ver });
    }
  }

  // The edges that wire a kept node in (AI chat's repurpose adds one per post) stay with it, as
  // long as both ends are still on the canvas.
  const edges = [...incoming.edges];
  if (restored.size) {
    const present = new Set(nodes.map(nodeIdOf));
    const have = new Set(edges.map((e) => (typeof e.id === "string" ? e.id : "")));
    for (const e of storedEdges) {
      const id = typeof e.id === "string" ? e.id : "";
      const source = typeof e.source === "string" ? e.source : "";
      const target = typeof e.target === "string" ? e.target : "";
      if (!id || have.has(id)) continue;
      if (!restored.has(source) && !restored.has(target)) continue;
      if (!present.has(source) || !present.has(target)) continue;
      edges.push(e);
      have.add(id);
    }
  }
  return { nodes, edges, kept };
}

/* ───────────────────────────── field-level three-way merge ───────────────────────────── */

/** Structural equality for JSON values; undefined and a missing key are the same. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return (a ?? null) === (b ?? null);
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameJson(v, b[i]));
  }
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!sameJson(a[k], b[k])) return false;
    return true;
  }
  return false;
}

export interface FieldMerge<T extends Obj> {
  merged: T;
  /** Groups both sides changed, to different values: the local side was kept for them. */
  conflicts: string[];
  /** The other side changed something the local copy did not have. */
  incoming: boolean;
  /** The local copy changed something since `base`. */
  local: boolean;
}

/**
 * Merge two edited copies of one record against the copy both started from. Keys in one group
 * change together (a slide's headline, body and visual direction are one piece of copy): a group
 * the local side did not touch takes the other side's values, one the other side did not touch
 * keeps the local values, and one both changed differently is a conflict — the local values stay,
 * so nothing the user typed is overwritten without them choosing. `ignore` keys are left as the
 * local copy has them; `soft` keys are derived (a score badge): changed on both sides they keep
 * the local value without counting as a conflict — the user's new words dropped the old score.
 */
export function mergeFields<T extends Obj>(
  base: Obj,
  local: T,
  other: Obj,
  opts: { groups?: string[][]; ignore?: Iterable<string>; touched?: Iterable<string>; soft?: Iterable<string> } = {},
): FieldMerge<T> {
  const ignore = new Set(opts.ignore ?? []);
  const soft = new Set(opts.soft ?? []);
  const groupOf = new Map<string, string>();
  for (const g of opts.groups ?? []) for (const k of g) groupOf.set(k, g[0]);
  const groups = new Map<string, string[]>();
  for (const k of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(other)])) {
    if (ignore.has(k)) continue;
    const g = groupOf.get(k) ?? k;
    const list = groups.get(g) ?? [];
    list.push(k);
    groups.set(g, list);
  }
  // Groups the local side is changing right now without it showing in `local` yet (an editor that
  // hands its text over 600 ms after the last key).
  const touched = new Set<string>();
  for (const k of opts.touched ?? []) touched.add(groupOf.get(k) ?? k);

  const merged: Obj = { ...local };
  const conflicts: string[] = [];
  let incoming = false;
  let changedLocally = false;
  for (const [g, keys] of groups) {
    const localChanged = touched.has(g) || keys.some((k) => !sameJson(local[k], base[k]));
    const otherChanged = keys.some((k) => !sameJson(other[k], base[k]));
    if (localChanged) changedLocally = true;
    if (!otherChanged) continue;
    const same = keys.every((k) => sameJson(local[k], other[k]));
    if (same && !touched.has(g)) continue;
    if (localChanged) {
      if (!keys.every((k) => soft.has(k))) conflicts.push(g);
      continue;
    }
    incoming = true;
    for (const k of keys) {
      if (other[k] === undefined) delete merged[k];
      else merged[k] = other[k];
    }
  }
  return { merged: merged as T, conflicts, incoming, local: changedLocally };
}
