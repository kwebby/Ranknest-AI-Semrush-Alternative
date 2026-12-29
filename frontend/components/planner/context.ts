"use client";

import { createContext, useContext } from "react";
import type { PlannerPage, PlannerView } from "@/lib/planner/types";

/**
 * What a planner node can ask the board to do.
 *
 * React Flow renders node components memoised, so they cannot take fresh callbacks as props;
 * the board publishes its actions here (the same reason AI Flow has FlowContext). The AI Flow
 * whiteboard nodes the planner reuses (shape, text, sticky, icon, draw, image) still talk to
 * FlowContext, which the board also provides.
 */
export interface PlannerActions {
  page: PlannerPage;
  /** The note whose BlockNote editor is mounted (only one at a time), or null. */
  editingId: string | null;
  setEditing: (id: string | null) => void;
  /** Merge into a node's data. Counts as an edit: undo step + autosave. */
  updateData: (id: string, patch: Record<string, unknown>) => void;
  resize: (id: string, w: number, h: number) => void;
  remove: (id: string) => void;
  /** Make a locked item movable again. */
  unlock: (id: string) => void;
  /** Open a document card's AI Flow document in the full-screen editor over the board. */
  openDoc: (id: string) => void;
  /** Switch the board to another view/day, optionally selecting one item there. */
  go: (view: PlannerView, day: string, focus?: string) => void;
}

const noop = () => {};

export const PlannerContext = createContext<PlannerActions | null>(null);

export function usePlanner(): PlannerActions {
  const ctx = useContext(PlannerContext);
  if (!ctx) {
    return {
      page: { view: "day", key: "", id: "", start: new Date(0), end: new Date(0), label: "" },
      editingId: null,
      setEditing: noop,
      updateData: noop,
      resize: noop,
      remove: noop,
      unlock: noop,
      openDoc: noop,
      go: noop,
    };
  }
  return ctx;
}
