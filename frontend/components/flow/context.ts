"use client";

import { createContext, useContext } from "react";
import type { FlowNodeData } from "./types";

/**
 * Everything a node can ask the canvas to do.
 *
 * Node components are memoised and rendered by React Flow, so they cannot take
 * callbacks as props — the canvas publishes its actions through this context
 * instead.
 */

const noop = () => {};

export interface FlowActions {
  property: string | null;
  /** Node currently open in the full-screen editor (its inline editor is paused). */
  editingId: string | null;
  updateNodeMarkdown: (id: string, markdown: string) => void;
  updateNodeTitle: (id: string, title: string) => void;
  regenerate: (id: string) => void;
  score: (id: string) => void;
  exportNode: (id: string, format: string) => void;
  repurpose: (id: string, formatId: string) => void;
  repurposeAll: (id: string) => void;
  fanOut: (id: string) => void;
  expand: (id: string) => void;
  resize: (id: string, w: number, h: number) => void;
  setNodeData: (id: string, data: Partial<FlowNodeData>) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  remove: (id: string) => void;
  /**
   * Open the image card (prompt and price first) for one social post (components/flow/PostImage).
   * Optional, like the two below: the Planner shows Flow's nodes without making images, and a node
   * hides the buttons when its canvas does not offer them.
   */
  createImage?: (id: string) => void;
  /** …for every social post wired from this document (the "All socials" result). */
  createImagesFor?: (id: string) => void;
  /** How many social posts with text are wired from this document. */
  postsFrom?: (id: string) => number;
  /**
   * AI Flow's own canvas only. Cards' connection points can be used with the keyboard (CardHandle), and
   * ink in the default black stays readable on a dark canvas (canvasNodes useInk). Planner does both its own way.
   */
  connectByKey?: boolean;
  themedInk?: boolean;
}

export const FlowContext = createContext<FlowActions>({
  property: null,
  editingId: null,
  updateNodeMarkdown: noop,
  updateNodeTitle: noop,
  regenerate: noop,
  score: noop,
  exportNode: noop,
  repurpose: noop,
  repurposeAll: noop,
  fanOut: noop,
  expand: noop,
  resize: noop,
  setNodeData: noop,
  bringToFront: noop,
  sendToBack: noop,
  remove: noop,
  createImage: noop,
  createImagesFor: noop,
  postsFrom: () => 0,
});

export const useFlow = () => useContext(FlowContext);
