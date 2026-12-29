/**
 * What AI chat did to an AI Flow document, followed live by whatever has that document open.
 *
 * AI chat's flow tools change saved documents (lib/ai/tools/flowedit.ts: an edit, a score, a
 * fact-check, links, social posts, research). An open AI Flow canvas holds its own copy of every
 * node and PUTs the whole canvas back on a debounce; the Planner's document overlay holds a copy of
 * one node. A flow tool's result card (a run `artifact` carrying `flow`, lib/ai/agent/protocol.ts)
 * is followed here, from ChatRunProvider: "flow:changed" `{ flowId, nodeIds }` on the window. The
 * canvas (FlowApp) and the overlay (DocOverlay) save their own pending edits first, then read the
 * document again and merge it (planReload below):
 *  - a node only AI chat changed takes AI chat's version, live, without a reload;
 *  - what the user changed and has not saved yet in OTHER nodes is kept;
 *  - a node both changed is a conflict: the user's version stays on screen, AI chat's stays in
 *    the database, and a notice offers to show AI chat's version or keep theirs — neither side is
 *    overwritten without the user choosing.
 * The server holds the same line on its own (lib/flow/merge.ts): a canvas save cannot put an older
 * copy of a node back, whether or not this event arrived.
 *
 * Replayed events (a run followed again from its start) change nothing: a node is taken only when
 * the database has a newer `data.ver` than the copy on screen.
 *
 * No React; `dispatch` and the path are injectable so the tests drive it without a browser.
 */

import { mergeFields, sameJson, verOf } from "@/lib/flow/merge";

/** Fired on window with `{ flowId, nodeIds? }` when AI chat changed an AI Flow document. */
export const FLOW_CHANGED = "flow:changed";

export interface FlowChange {
  flowId: string;
  nodeIds?: string[];
}

export interface FlowLiveDeps {
  dispatch: (name: string, detail: unknown) => void;
  /** The window's path: only a canvas or the planner (its document overlay and cards) can show a document. */
  path: () => string;
}

const browserDeps = (): FlowLiveDeps => ({
  dispatch: (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail })),
  path: () => window.location.pathname,
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pages that can have an AI Flow document open: the canvas, and the planner's overlay and cards. */
const FLOW_PAGES = ["/flow/", "/dashboard/planner"];

/** Tell an open canvas or document overlay what a flow tool changed. Never throws. */
export function followFlowChange(change: FlowChange | null | undefined, deps: FlowLiveDeps = browserDeps()): void {
  try {
    if (!change || typeof change.flowId !== "string" || !UUID_RE.test(change.flowId)) return;
    const path = deps.path();
    if (!FLOW_PAGES.some((p) => path.startsWith(p))) return;
    const nodeIds = Array.isArray(change.nodeIds) ? [...new Set(change.nodeIds.filter((id) => typeof id === "string" && id))] : undefined;
    deps.dispatch(FLOW_CHANGED, { flowId: change.flowId, ...(nodeIds?.length ? { nodeIds } : {}) });
  } catch {
    // A courtesy: the canvas's next save is refused for a stale node anyway, and it reads it then.
  }
}

/* ───────────────────────────── merging a re-read canvas ───────────────────────────── */

type Obj = Record<string, unknown>;

export interface CanvasNodeLike {
  id: string;
  data: Obj;
  [key: string]: unknown;
}

export interface CanvasEdgeLike {
  id: string;
  source: string;
  target: string;
  [key: string]: unknown;
}

/** A node's words: chat's edit changes them together, and so does the user typing. */
export const TEXT_KEYS = ["markdown", "title", "links", "text"];

/**
 * Compared as neither side's edit: `ver` is the server's stamp, `rev` the canvas's own counter
 * that remounts an editor, and the rest are canvas job state no tool sets.
 */
export const IGNORE_KEYS = ["ver", "rev", "phase"];

/** Derived from the words: the user's edit drops it, so their side wins without a conflict. */
export const SOFT_KEYS = ["score"];

export interface CanvasConflict {
  id: string;
  /** The database's version of the node (AI chat's). */
  ver: number;
  title: string;
  server: CanvasNodeLike;
}

export interface ReloadPlan {
  /** Nodes on the canvas that take new data: AI chat's version, merged with what the user changed elsewhere in them. */
  update: Map<string, Obj>;
  /** Nodes whose words change (their editor is remounted to show them). */
  remount: Set<string>;
  /** Nodes the database has and the canvas does not: appended by AI chat, or changed by it after the user deleted them. */
  add: CanvasNodeLike[];
  /** Edges that wire added nodes in. */
  addEdges: CanvasEdgeLike[];
  /** Of `add`, the ones the user had deleted (said in the notice). */
  restored: string[];
  /** Every node still in conflict after this read (the old ones that remain, and new ones). */
  conflicts: Map<string, CanvasConflict>;
  /** The database's copy of each node this plan takes: becomes the canvas's synced copy once applied. */
  synced: Map<string, CanvasNodeLike>;
}

const titleOf = (n: CanvasNodeLike | undefined): string => {
  const d = n?.data ?? {};
  for (const k of ["title", "formatName", "topic"]) {
    const v = d[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "this document";
};

/**
 * Three-way merge of a canvas with the document as the database has it now. `local` is what the
 * canvas shows, `base` the copy of each node it last synced (load, a save that landed, or a
 * merge), `server` the document just read. `touched` are nodes the user is typing in right now:
 * their words count as changed even before the editor hands them over. Pure.
 */
export function planReload(input: {
  local: CanvasNodeLike[];
  localEdges: CanvasEdgeLike[];
  base: Map<string, CanvasNodeLike>;
  server: CanvasNodeLike[];
  serverEdges: CanvasEdgeLike[];
  touched?: Set<string>;
  conflicts?: Map<string, CanvasConflict>;
}): ReloadPlan {
  const localById = new Map(input.local.map((n) => [n.id, n]));
  const serverIds = new Set(input.server.map((n) => n.id));
  const plan: ReloadPlan = {
    update: new Map(),
    remount: new Set(),
    add: [],
    addEdges: [],
    restored: [],
    conflicts: new Map([...(input.conflicts ?? new Map<string, CanvasConflict>())].filter(([id]) => serverIds.has(id))),
    synced: new Map(),
  };

  for (const s of input.server) {
    if (!s || typeof s.id !== "string") continue;
    const sv = verOf(s);
    const l = localById.get(s.id);
    const b = input.base.get(s.id);
    if (!l) {
      if (!b) {
        // Never on this canvas: AI chat added it (a social post, research).
        plan.add.push(s);
        plan.synced.set(s.id, s);
      } else if (sv > verOf(b)) {
        // The user deleted it, and AI chat changed it since: losing AI chat's work silently is
        // the worse of the two, so it comes back and the notice says so.
        plan.add.push(s);
        plan.restored.push(s.id);
        plan.synced.set(s.id, s);
      }
      continue;
    }
    const lv = verOf(l);
    if (sv <= lv) continue;
    const known = plan.conflicts.get(s.id);
    if (known && known.ver >= sv) continue;
    const merged = mergeFields(b?.data ?? l.data, l.data, s.data, {
      groups: [TEXT_KEYS],
      ignore: IGNORE_KEYS,
      soft: SOFT_KEYS,
      touched: input.touched?.has(s.id) ? TEXT_KEYS : [],
    });
    if (merged.conflicts.length) {
      plan.conflicts.set(s.id, { id: s.id, ver: sv, title: titleOf(s), server: s });
      continue;
    }
    plan.conflicts.delete(s.id);
    const data: Obj = { ...merged.merged, ver: sv };
    const wordsChanged = TEXT_KEYS.some((k) => !sameJson(data[k], l.data[k]));
    if (wordsChanged) {
      data.rev = (typeof l.data.rev === "number" ? l.data.rev : 0) + 1;
      plan.remount.add(s.id);
    }
    plan.update.set(s.id, data);
    plan.synced.set(s.id, s);
  }

  if (plan.add.length) {
    const added = new Set(plan.add.map((n) => n.id));
    const have = new Set(input.localEdges.map((e) => e.id));
    const present = new Set([...localById.keys(), ...added]);
    for (const e of input.serverEdges) {
      if (!e || typeof e.id !== "string" || have.has(e.id)) continue;
      if (!added.has(e.source) && !added.has(e.target)) continue;
      if (!present.has(e.source) || !present.has(e.target)) continue;
      plan.addEdges.push(e);
      have.add(e.id);
    }
  }
  return plan;
}

/**
 * Apply a plan to the canvas's CURRENT nodes (React state may have moved on since the plan was
 * made from `snapshot`): a node the user changed in between is left alone — its next save is
 * refused as stale and the canvas reads it again then. Returns the nodes and the ids that took
 * the plan (only those become synced). Pure, so it is safe inside a state updater.
 */
export function applyReload<N extends CanvasNodeLike>(
  current: N[],
  plan: ReloadPlan,
  snapshot: Map<string, Obj>,
): { nodes: N[]; applied: string[] } {
  const applied: string[] = [];
  const have = new Set<string>();
  let changed = false;
  const nodes = current.map((n) => {
    have.add(n.id);
    const data = plan.update.get(n.id);
    if (!data) return n;
    if (snapshot.get(n.id) !== n.data) return n;
    applied.push(n.id);
    changed = true;
    return { ...n, data } as N;
  });
  for (const a of plan.add) {
    if (have.has(a.id)) continue;
    nodes.push(a as N);
    applied.push(a.id);
    changed = true;
  }
  return { nodes: changed ? nodes : current, applied };
}
