/**
 * DataForSEO's live LLM Mentions endpoints, as the scopes' runner (./run) takes them: one call, its
 * first result and what DataForSEO said it cost. Server-only. Never throws: a failure comes back as
 * `ok: false` with the reason, and 40102 ("No Search Results", still billed) as an empty answer. A call
 * that times out or fails before DataForSEO names a cost comes back with `costUnknown`.
 */

import { dfsLiveTask } from "@/lib/dataforseo/client";
import type { Send } from "./run";

/** 120 s is what the docs give a Live call; a little over, so DataForSEO answers before we give up. */
const TIMEOUT_MS = 130_000;
const NO_RESULTS = 40102;

export const sendLive: Send = async (path, payload) => {
  try {
    const task = await dfsLiveTask<unknown>(path, payload, { timeoutMs: TIMEOUT_MS });
    const cost = task.cost ?? 0;
    // No cost in the answer: it may still have been billed, so the runner counts its ceiling.
    const unknown = task.cost === null ? { costUnknown: true } : {};
    if (task.statusCode === NO_RESULTS) return { ok: true, noResults: true, result: null, cost, ...unknown };
    if (task.statusCode >= 40000) return { ok: false, result: null, cost, error: `${task.statusCode} ${task.statusMessage}`.trim(), ...unknown };
    return { ok: true, result: task.result[0] ?? null, cost, ...unknown };
  } catch (err) {
    // Timed out, cut off or refused before a task came back: whether it was billed isn't known.
    return { ok: false, result: null, cost: 0, costUnknown: true, error: String((err as Error)?.message ?? err) };
  }
};
