"use client";

import { useSyncExternalStore } from "react";
import type { PlanModel, PlanSourceId } from "@/lib/ai/plans/types";
import { ApiError, plansApi, type PlansOverview } from "../api";
import { prepareOutside } from "./browser";

/**
 * What the page knows about the two plans: the server's status snapshot (GET /api/ai/plans —
 * who is signed in, where Claude Code is), each plan's models, and the buttons' busy state.
 * No token, code verifier or device id ever reaches it: the server returns only words, the
 * account e-mail and the short user code meant to be read.
 *
 * The server pushes nothing, so while the ChatGPT sign-in
 * waits on OpenAI's page the status is polled every 1.5 s — only while a watcher is mounted
 * (Settings → API keys & models is open), and never past 16 minutes (the server gives up after 15).
 *
 * A module store (no dependency): one snapshot for every component on the page, read with
 * useSyncExternalStore. Results are confirmed inline in the card that did the work (`notice`),
 * never a toast.
 */

export const POLL_MS = 1500;
export const POLL_MAX_MS = 16 * 60_000;
/** A surface re-reads the status when it is older than this (free: no model request is sent). */
export const STATUS_STALE_MS = 30_000;

export type PlanBusy =
  | "sign-in-browser"
  | "sign-in-device"
  | "cancel"
  | "sign-out"
  | "terminal"
  | "check"
  | "look"
  | null;

export interface PlansState {
  status: PlansOverview | null;
  /** When `status` was read (ms). */
  readAt: number;
  loading: boolean;
  /** The status could not be read at all. */
  loadError: string | null;
  models: Partial<Record<PlanSourceId, PlanModel[]>>;
  modelsLoading: Partial<Record<PlanSourceId, boolean>>;
  modelsError: Partial<Record<PlanSourceId, string | null>>;
  busy: PlanBusy;
  /** The last button's own failure, shown in that plan's card (cleared by its next action). */
  actionError: { source: PlanSourceId; message: string; code?: string } | null;
  /** The last button's own success, said in that plan's card. */
  notice: { source: PlanSourceId; message: string } | null;
  /** Terminal was opened for the Claude sign-in: the card says what to do next. */
  terminalOpened: boolean;
}

const INITIAL: PlansState = {
  status: null,
  readAt: 0,
  loading: false,
  loadError: null,
  models: {},
  modelsLoading: {},
  modelsError: {},
  busy: null,
  actionError: null,
  notice: null,
  terminalOpened: false,
};

let state: PlansState = { ...INITIAL };
const listeners = new Set<() => void>();

function set(patch: Partial<PlansState> | ((s: PlansState) => Partial<PlansState>)): void {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function getPlansState(): PlansState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The whole snapshot (re-renders on any change; the card is small). */
export function usePlansState(): PlansState {
  return useSyncExternalStore(subscribe, getPlansState, () => INITIAL);
}

/** Tests only: back to the first read. */
export function resetPlansStore(): void {
  stopPolling();
  watchers = 0;
  inflight = null;
  state = { ...INITIAL };
  for (const l of listeners) l();
}

const messageOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : "Something went wrong. Try again.";

/* ───────────────────────────── status ───────────────────────────── */

let inflight: Promise<PlansOverview | null> | null = null;

/** Takes a status the server returned: announces a finished sign-in, keeps polling in step. */
function accept(next: PlansOverview): void {
  const was = state.status?.chatgpt.state;
  const now = next.chatgpt.state;
  set({ status: next, readAt: Date.now(), loadError: null });
  if (was === "signing-in" && now === "signed-in") {
    set({ notice: { source: "chatgpt", message: "Signed in to your ChatGPT plan." }, actionError: null });
    // The list may have been the built-in one while signed out: read the account's own.
    void loadPlanModels("chatgpt", true);
  } else if (was === "signing-in" && now !== "signing-in" && next.chatgpt.message) {
    set({ actionError: { source: "chatgpt", message: next.chatgpt.message } });
  }
  syncPolling();
}

/** Reads the plans' status (one read at a time). `refresh` looks for Claude Code again. */
export function refreshPlans(opts?: { refresh?: boolean }): Promise<PlansOverview | null> {
  if (inflight && !opts?.refresh) return inflight;
  set({ loading: true });
  const run = plansApi
    .status(!!opts?.refresh)
    .then((next) => {
      accept(next);
      return next;
    })
    .catch((err: unknown) => {
      set({ loadError: messageOf(err) });
      return null;
    })
    .finally(() => {
      set({ loading: false });
      if (inflight === run) inflight = null;
    });
  inflight = run;
  return run;
}

/** Re-reads when the snapshot is older than STATUS_STALE_MS (chat and pickers call this). */
export function refreshPlansIfStale(): void {
  if (Date.now() - state.readAt > STATUS_STALE_MS) void refreshPlans();
}

/** A plan's models (free: the ChatGPT list is read with the sign-in, Claude's are aliases). */
export async function loadPlanModels(source: PlanSourceId, refresh = false): Promise<PlanModel[] | null> {
  if (state.modelsLoading[source]) return state.models[source] ?? null;
  if (state.models[source] && !refresh) return state.models[source] ?? null;
  set((s) => ({
    modelsLoading: { ...s.modelsLoading, [source]: true },
    modelsError: { ...s.modelsError, [source]: null },
  }));
  try {
    const list = await plansApi.models(source, refresh);
    set((s) => ({ models: { ...s.models, [source]: list } }));
    return list;
  } catch (err) {
    set((s) => ({ modelsError: { ...s.modelsError, [source]: messageOf(err) } }));
    return null;
  } finally {
    set((s) => ({ modelsLoading: { ...s.modelsLoading, [source]: false } }));
  }
}

/* ───────────────────────────── polling while the ChatGPT sign-in waits ───────────────────────────── */

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollStartedAt = 0;
let watchers = 0;

function stopPolling(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function syncPolling(): void {
  const waiting = state.status?.chatgpt.state === "signing-in";
  if (!waiting || watchers === 0) return stopPolling();
  if (pollTimer) return;
  pollStartedAt = Date.now();
  pollTimer = setInterval(() => {
    if (Date.now() - pollStartedAt > POLL_MAX_MS) return stopPolling();
    void refreshPlans();
  }, POLL_MS);
}

/** The Settings card is open: poll while a sign-in waits. Returns the unmount. */
export function watchSignIn(): () => void {
  watchers += 1;
  syncPolling();
  return () => {
    watchers = Math.max(0, watchers - 1);
    syncPolling();
  };
}

/** Tests only: whether the status is being polled. */
export const isPolling = (): boolean => pollTimer !== null;

/* ───────────────────────────── the buttons ───────────────────────────── */

async function act(
  busy: Exclude<PlanBusy, null>,
  source: PlanSourceId,
  run: () => Promise<unknown>,
): Promise<boolean> {
  if (state.busy) return false;
  set({ busy, actionError: null, notice: null });
  try {
    await run();
    return true;
  } catch (err) {
    set({
      actionError: {
        source,
        message: messageOf(err),
        code: err instanceof ApiError ? String(err.code) : undefined,
      },
    });
    // The server may have recorded why (a busy port): read it so the card can offer the code.
    void refreshPlans();
    return false;
  } finally {
    set({ busy: null });
  }
}

/** Merges one plan's status into the snapshot without a second read. */
function patchStatus<K extends "chatgpt" | "claude">(key: K, value: PlansOverview[K]): void {
  if (!state.status) return void refreshPlans();
  accept({ ...state.status, [key]: value });
}

/**
 * Starts the ChatGPT sign-in. "browser" opens OpenAI's page (in a window prepared
 * inside the click, so it is not blocked); "device" shows a short code to enter on OpenAI's page.
 */
export function signInChatGpt(method: "browser" | "device"): Promise<boolean> {
  // Checked before a window is prepared, so a second click never leaves a blank tab behind.
  if (state.busy) return Promise.resolve(false);
  const target = method === "browser" ? prepareOutside() : null;
  return act(method === "browser" ? "sign-in-browser" : "sign-in-device", "chatgpt", async () => {
    try {
      const next = await plansApi.chatgptSignIn(method);
      patchStatus("chatgpt", next);
      if (target) {
        if (next.pending?.url) target.open(next.pending.url);
        else target.cancel();
      }
    } catch (err) {
      target?.cancel();
      throw err;
    }
  });
}

export function cancelChatGptSignIn(): Promise<boolean> {
  return act("cancel", "chatgpt", async () => patchStatus("chatgpt", await plansApi.chatgptCancel()));
}

export async function signOutChatGpt(): Promise<boolean> {
  const ok = await act("sign-out", "chatgpt", async () => {
    await plansApi.chatgptSignOut();
    // Said at once (a read already in flight may predate the sign-out), then confirmed.
    patchStatus("chatgpt", { state: "signed-out" });
    await refreshPlans({ refresh: true });
  });
  if (ok) {
    set((s) => {
      const models = { ...s.models };
      delete models.chatgpt;
      return {
        models,
        notice: { source: "chatgpt", message: "Signed out. The sign-in was removed from this computer." },
      };
    });
  }
  return ok;
}

/** Opens Terminal running the user's own Claude Code, where they sign in on Anthropic's page. */
export function openClaudeSignIn(): Promise<boolean> {
  return act("terminal", "claude", async () => {
    const result = await plansApi.claudeSignIn();
    if (!result?.opened) throw new Error(result?.message || "RanknestAI couldn't open Terminal. Open Terminal yourself and run: claude");
    set({ terminalOpened: true });
  });
}

/** Checks the Claude sign-in: ready, or not signed in (may use one tiny request of the plan). */
export async function checkClaude(): Promise<boolean> {
  const ok = await act("check", "claude", async () => patchStatus("claude", await plansApi.claudeCheck()));
  const now = state.status?.claude.state;
  if (ok && now === "ready") {
    set({ terminalOpened: false, notice: { source: "claude", message: "Claude Code is ready. AI can run on your Claude plan." } });
    void loadPlanModels("claude");
  }
  return ok;
}

/** Looks for Claude Code again (free: nothing is sent). */
export function lookForClaude(): Promise<boolean> {
  return act("look", "claude", async () => {
    const next = await refreshPlans({ refresh: true });
    if (!next) throw new Error(state.loadError || "Couldn't look for Claude Code. Try again.");
  });
}

/** Clears a plan card's notice (its close button, or the next action). */
export function dismissNotice(): void {
  set({ notice: null });
}
