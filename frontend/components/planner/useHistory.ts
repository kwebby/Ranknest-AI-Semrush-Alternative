"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { PlannerEdge, PlannerNode } from "./serialize";
import { plainNode, stableStringify } from "./serialize";

/**
 * Undo and redo for the board — xyflow has no command stack of its own.
 *
 * The history is a list of SNAPSHOTS of the committed state (nodes without the printed calendar,
 * plus edges), with a cursor at the current one. The board commits after each finished change:
 * an add, a delete, a drag that stopped, a resize or data edit once it settles, a stroke, an
 * erase. Undo moves the cursor back and hands the board that snapshot to restore; the autosave
 * then writes the difference like any other edit, so undo needs no server support.
 *
 * Snapshots hold the node objects themselves. React state updates replace only the nodes that
 * changed, so consecutive snapshots share almost everything and a hundred of them cost little.
 *
 * A step may carry an `effect` for work that lives outside this page's items — "Move to date…"
 * puts the item on another day's page, so redoing it has to put it there again.
 */

export interface Snapshot {
  nodes: PlannerNode[];
  edges: PlannerEdge[];
}

export interface HistoryEffect {
  undo?: () => void;
  redo?: () => void;
}

interface Entry {
  snap: Snapshot;
  effect?: HistoryEffect;
}

/**
 * What an undo step compares: a node as stored (selection, drag state, measured size and the
 * flags the board derives from its data are not edits), an edge without its selection and the
 * markers the board derives from its data.
 */
function comparableNode(n: PlannerNode): string {
  return stableStringify(plainNode(n));
}

function comparableEdge(e: PlannerEdge): string {
  const { selected: _s, markerEnd: _me, markerStart: _ms, animated: _a, sourceHandle: _sh, targetHandle: _th, ...rest } = e;
  return stableStringify(rest);
}

function sameList<T extends { id: string }>(a: T[], b: T[], key: (el: T) => string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (a[i].id !== b[i].id || key(a[i]) !== key(b[i])) return false;
  }
  return true;
}

export const sameSnapshot = (a: Snapshot, b: Snapshot): boolean =>
  sameList(a.nodes, b.nodes, comparableNode) && sameList(a.edges, b.edges, comparableEdge);

export function useHistory(limit = 100) {
  const stack = useRef<Entry[]>([]);
  const index = useRef(-1);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  /** Start over from `snap` (a freshly loaded page). */
  const reset = useCallback(
    (snap: Snapshot) => {
      stack.current = [{ snap }];
      index.current = 0;
      bump();
    },
    [bump],
  );

  /** Record `snap` as the new current state. Returns false when nothing actually changed. */
  const push = useCallback(
    (snap: Snapshot, effect?: HistoryEffect): boolean => {
      const current = stack.current[index.current];
      if (current && !effect && sameSnapshot(current.snap, snap)) return false;
      const next = stack.current.slice(0, index.current + 1);
      next.push({ snap, effect });
      while (next.length > limit + 1) next.shift();
      stack.current = next;
      index.current = next.length - 1;
      bump();
      return true;
    },
    [limit, bump],
  );

  /** Step back; returns the snapshot to restore, or null at the start. */
  const undo = useCallback((): Snapshot | null => {
    if (index.current <= 0) return null;
    const entry = stack.current[index.current];
    index.current -= 1;
    entry.effect?.undo?.();
    bump();
    return stack.current[index.current].snap;
  }, [bump]);

  const redo = useCallback((): Snapshot | null => {
    if (index.current >= stack.current.length - 1) return null;
    index.current += 1;
    const entry = stack.current[index.current];
    entry.effect?.redo?.();
    bump();
    return entry.snap;
  }, [bump]);

  /**
   * Rewrite every snapshot — for items that arrive from outside the board (a quick note from the
   * dock), which undo must never take away because the board never added them.
   */
  const mapAll = useCallback((fn: (snap: Snapshot) => Snapshot) => {
    stack.current = stack.current.map((e) => ({ ...e, snap: fn(e.snap) }));
  }, []);

  /** Whether the step the cursor is on is still the latest (for an in-place "Undo" button). */
  const depth = useCallback(() => index.current, []);

  return useMemo(
    () => ({
      reset,
      push,
      undo,
      redo,
      mapAll,
      depth,
      canUndo: index.current > 0,
      canRedo: index.current < stack.current.length - 1,
    }),
    // `version` is what makes canUndo/canRedo re-read the refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reset, push, undo, redo, mapAll, depth, version],
  );
}
