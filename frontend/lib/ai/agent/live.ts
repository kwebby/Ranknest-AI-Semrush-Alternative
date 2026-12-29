/**
 * Which conversations have a run working on them right now — read without loading the run
 * machinery (the loop pulls in every tool service). The compat save route only needs this.
 *
 * The registry itself is ./runs.ts; it, ./recovery.ts and this file share one globalThis slot,
 * because Next.js evaluates each module once per route bundle.
 *
 * Server-only (no runtime imports).
 */

import { isTerminalRun, type RunStatus } from "./protocol";

export const RUNS_STATE_KEY = Symbol.for("ranknest.ai.agent.runs");

/** The part of a live run this module (and ./forget.ts) reads. */
export interface LiveRunView {
  id: string;
  conversationId: string;
  persist: boolean;
  status: RunStatus;
  closed: boolean;
  /** Stop — what deleting the chat a run is writing does to it. */
  controller?: AbortController;
}

/** The process's run registry slot (created on first use, by whichever module gets there first). */
export interface RunsSlot<R extends LiveRunView = LiveRunView> {
  runs: Map<string, R>;
  /** Conversations a run is being started for (between the check and the registration). */
  reserved: Set<string>;
  /** The once-per-process recovery of what the last process left running (./recovery.ts). */
  recovered: Promise<void> | null;
}

export function runsSlot<R extends LiveRunView = LiveRunView>(): RunsSlot<R> {
  const g = globalThis as { [RUNS_STATE_KEY]?: RunsSlot<R> };
  return (g[RUNS_STATE_KEY] ??= { runs: new Map(), reserved: new Set(), recovered: null });
}

/** The live run (one that saves its conversation) working on this conversation, or null. */
export function liveRunFor(conversationId: string): { id: string } | null {
  const state = (globalThis as { [RUNS_STATE_KEY]?: RunsSlot })[RUNS_STATE_KEY];
  for (const run of state?.runs.values() ?? []) {
    if (run.persist && run.conversationId === conversationId && !run.closed && !isTerminalRun(run.status)) return { id: run.id };
  }
  return null;
}
