/**
 * In-memory jobs for the long operations: building a backup, reading or staging a restore,
 * cleanup, compacting. The UI starts one, gets `{ jobId }`, and polls
 * GET /api/backup/jobs/<id> for JobState.
 *
 * "Heavy" jobs (everything except restore-inspect) are exclusive: they all read or rewrite
 * the whole database, so a second one while the first runs gets BackupError("busy").
 *
 * Jobs live on globalThis so every route module in the server process sees the same table.
 * Finished jobs are kept for an hour so a page that reloads can still read the result.
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import type { BackupErrorCode, JobKind, JobState } from "./types";

export class BackupError extends Error {
  readonly code: BackupErrorCode;
  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export function isAbort(err: unknown): boolean {
  return (
    (err instanceof BackupError && err.code === "canceled") ||
    (err instanceof Error && (err.name === "AbortError" || err.message === "canceled"))
  );
}

export interface JobContext {
  readonly id: string;
  readonly signal: AbortSignal;
  /** Update the progress line. `pct` null = indeterminate; omitted = unchanged. */
  phase(text: string, pct?: number | null): void;
  pct(value: number | null): void;
  /** Throws BackupError("canceled") once the user pressed Cancel. Call between steps. */
  check(): void;
  /** Disallow Cancel from here on (e.g. while files are being moved into place). */
  lockCancel(): void;
}

interface JobEntry {
  state: JobState;
  controller: AbortController;
}

const HEAVY: JobKind[] = ["backup", "restore-stage", "cleanup", "compact"];
const KEEP_MS = 60 * 60 * 1000;

const g = globalThis as typeof globalThis & { __rnBackupJobs?: Map<string, JobEntry> };
function table(): Map<string, JobEntry> {
  if (!g.__rnBackupJobs) g.__rnBackupJobs = new Map();
  return g.__rnBackupJobs;
}

function prune(): void {
  const now = Date.now();
  for (const [id, entry] of table()) {
    const done = entry.state.finishedAt ? Date.parse(entry.state.finishedAt) : NaN;
    if (Number.isFinite(done) && now - done > KEEP_MS) table().delete(id);
  }
}

/** The heavy job running right now, if any. */
export function activeJob(): JobState | null {
  for (const entry of table().values()) {
    if (entry.state.status === "running" && HEAVY.includes(entry.state.kind)) return { ...entry.state };
  }
  return null;
}

export function getJob(id: string): JobState | null {
  const entry = table().get(id);
  return entry ? { ...entry.state } : null;
}

export function cancelJob(id: string): JobState | null {
  const entry = table().get(id);
  if (!entry) return null;
  if (entry.state.status === "running" && entry.state.cancelable) entry.controller.abort();
  return { ...entry.state };
}

/**
 * Start `run` as a job and return its initial state immediately. Throws BackupError("busy")
 * when `kind` is heavy and another heavy job is running.
 */
export function startJob<R>(
  kind: JobKind,
  run: (ctx: JobContext) => Promise<R>,
  opts: { cancelable?: boolean; phase?: string } = {},
): JobState<R> {
  prune();
  if (HEAVY.includes(kind)) {
    const busy = activeJob();
    if (busy) throw new BackupError("busy", "Another backup, restore or cleanup is still running.");
  }
  const id = randomUUID();
  const controller = new AbortController();
  const state: JobState = {
    id,
    kind,
    status: "running",
    phase: opts.phase ?? "Starting…",
    pct: null,
    startedAt: new Date().toISOString(),
    cancelable: opts.cancelable !== false,
  };
  table().set(id, { state, controller });

  const ctx: JobContext = {
    id,
    signal: controller.signal,
    phase(text, pct) {
      state.phase = text;
      if (pct !== undefined) state.pct = pct === null ? null : clamp(pct);
    },
    pct(value) {
      state.pct = value === null ? null : clamp(value);
    },
    check() {
      if (controller.signal.aborted) throw new BackupError("canceled", "Canceled.");
    },
    lockCancel() {
      state.cancelable = false;
    },
  };

  void (async () => {
    try {
      const result = await run(ctx);
      state.result = result;
      state.status = "done";
      state.pct = 100;
    } catch (err) {
      if (isAbort(err)) {
        state.status = "canceled";
        state.error = "Canceled.";
        state.errorCode = "canceled";
      } else {
        state.status = "error";
        state.error = err instanceof Error ? err.message : String(err);
        state.errorCode = err instanceof BackupError ? err.code : "internal";
        console.error(`[backup] ${kind} job failed:`, state.error);
      }
    } finally {
      state.finishedAt = new Date().toISOString();
      state.cancelable = false;
    }
  })();

  return { ...state } as JobState<R>;
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Route helper: the JSON body and status for an error thrown by this feature. */
export function errorBody(err: unknown): { body: { error: string; code: BackupErrorCode }; status: number } {
  if (err instanceof BackupError) {
    const status =
      err.code === "busy" ? 409 : err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : err.code === "internal" ? 500 : 400;
    return { body: { error: err.message, code: err.code }, status };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { body: { error: message, code: "internal" }, status: 500 };
}
