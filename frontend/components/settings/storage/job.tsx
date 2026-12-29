"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import { ApiError, backupApi, useJob } from "../api";
import { Button, Note, ProgressBar } from "../ui";
import {
  STORAGE_AREA_LABELS,
  areaForTable,
  formatBytes,
  type CleanupRunResult,
  type CleanupTargetId,
  type JobState,
} from "@/lib/backup/types";
import type { CompactOutcome } from "@/lib/cleanup/compact";

/**
 * The one cleanup / compact job this page can have running. The server allows a single heavy
 * job at a time (backup, restore, cleanup, compact), so the page tracks one too, and every
 * other destructive button stays disabled while it runs.
 *
 * The job id is kept in sessionStorage: a user who starts a VACUUM FULL, wanders off to
 * another page and comes back sees the same progress bar instead of a page that has
 * forgotten anything is happening (and a Clean up button that would only answer "busy").
 */

export type JobOrigin =
  | { kind: "cleanup"; target: CleanupTargetId; label: string }
  | { kind: "compact"; mode: "vacuum" | "full" }
  | { kind: "safety"; label: string };

export interface TrackedJob {
  id: string;
  origin: JobOrigin;
}

/**
 * What a compact job hands back; a cleanup job nests the same shape under `compact`. The
 * contract's { mode, beforeBytes, afterBytes } plus, after a cleanup, the tables rewritten and
 * their own before/after (lib/cleanup/compact CompactOutcome).
 */
export type CompactResult = CompactOutcome;
export type StorageJobResult = CleanupRunResult | CompactResult;

const SESSION_KEY = "ranknest.storage.job";

function readSession(): TrackedJob | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    const j = raw ? (JSON.parse(raw) as TrackedJob) : null;
    return j && typeof j.id === "string" && j.origin ? j : null;
  } catch {
    return null;
  }
}

function writeSession(job: TrackedJob | null) {
  try {
    if (job) window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(job));
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: the job still runs, the page just won't pick it up after a reload */
  }
}

export function useStorageJob(onFinished: () => void) {
  const [job, setJob] = useState<TrackedJob | null>(null);
  const state = useJob<StorageJobResult>(job?.id ?? null);
  const finishedRef = useRef<string | null>(null);

  // Resume after a navigation — but only a job the server still knows. One it has forgotten (the
  // app restarted, or it finished over an hour ago) is dropped quietly instead of greeting the
  // member with an error about something they can no longer act on.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const saved = readSession();
      if (!saved) return;
      try {
        await backupApi.job(saved.id);
        if (alive) setJob(saved);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) writeSession(null);
        else if (alive) setJob(saved);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Refresh sizes and previews exactly once per job, when it stops running.
  useEffect(() => {
    if (!state || !job || state.id !== job.id || state.status === "running") return;
    if (finishedRef.current === state.id) return;
    finishedRef.current = state.id;
    onFinished();
  }, [state, job, onFinished]);

  const start = useCallback(async (origin: JobOrigin, begin: () => Promise<{ jobId: string }>) => {
    const { jobId } = await begin();
    const next = { id: jobId, origin };
    writeSession(next);
    setJob(next);
  }, []);

  const dismiss = useCallback(() => {
    writeSession(null);
    setJob(null);
  }, []);

  const current = job && state?.id === job.id ? state : null;
  /** True from the click until the server says it stopped — covers the gap before the first poll. */
  const running = !!job && (!current || current.status === "running");

  return { job, state: current, running, start, dismiss };
}

/** Plain-language line for a failed start: "busy" is the one users actually hit. */
export function startErrorText(err: unknown): string {
  // Also a 409, but the server's own words say what changed and what to do.
  if (err instanceof ApiError && err.code === "property_changed") return err.message;
  if (err instanceof ApiError && (err.status === 409 || err.code === "busy")) {
    return "A backup, restore or cleanup is already running. Wait for it to finish, then try again.";
  }
  return err instanceof Error ? err.message : "Something went wrong. Try again.";
}

/**
 * Progress, then the outcome, in the panel that started the job. Cancel shows only while the
 * server still allows it (a job locks cancel once it starts moving files).
 */
export function JobStatus({
  job,
  state,
  onDismiss,
  onRetry,
}: {
  job: TrackedJob;
  state: JobState<StorageJobResult> | null;
  onDismiss: () => void;
  onRetry?: () => void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const cancel = async () => {
    setCancelling(true);
    setCancelError(null);
    try {
      await backupApi.cancel(job.id);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : "Couldn't cancel.");
    } finally {
      setCancelling(false);
    }
  };

  const title = jobTitle(job.origin);

  if (!state || state.status === "running") {
    return (
      <div className="rounded-md bg-raise px-3 py-2.5 text-xs" aria-live="polite">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 font-medium text-ink">
            {title}
            <span className="block text-[11px] font-normal text-ink2">
              {state?.phase || "Starting…"}
            </span>
          </p>
          <div className="flex items-center gap-3">
            {state?.pct != null && (
              <span className="text-ink2">
                {Math.round(state.pct)}%
              </span>
            )}
            {state?.cancelable && (
              <Button variant="quiet" onClick={() => void cancel()} busy={cancelling}>
                Cancel
              </Button>
            )}
          </div>
        </div>
        <ProgressBar pct={state?.pct ?? null} label={title} />
        {cancelError && (
          <p role="alert" className="mt-2 text-ink">
            <StatusMark tone="bad" wrap>
              {cancelError}
            </StatusMark>
          </p>
        )}
      </div>
    );
  }

  const close = (
    <Button variant="quiet" size="sm" className="rn-btn-icon" onClick={onDismiss} aria-label="Dismiss" title="Dismiss">
      <X aria-hidden />
    </Button>
  );

  if (state.status === "error") {
    return (
      <Note
        tone="error"
        action={
          <>
            {onRetry && (
              <Button size="sm" onClick={onRetry}>
                Try again
              </Button>
            )}
            {close}
          </>
        }
      >
        <p className="font-semibold">{failedTitle(job.origin)}</p>
        <p>{state.error || "Something went wrong."}</p>
        <ResultLines origin={job.origin} result={state.result} />
      </Note>
    );
  }

  if (state.status === "canceled") {
    return (
      <Note tone="info" action={close}>
        <p className="font-semibold">Stopped.</p>
        <p>
          {job.origin.kind === "compact"
            ? "The database was left as it was."
            : "Anything removed before you pressed Cancel stays removed; the rest is untouched."}
        </p>
        <ResultLines origin={job.origin} result={state.result} />
      </Note>
    );
  }

  return (
    <Note tone="success" action={close}>
      <ResultLines origin={job.origin} result={state.result} done />
    </Note>
  );
}

// A "vacuum" compact origin only comes back from a session saved by an older build.
function jobTitle(origin: JobOrigin): string {
  if (origin.kind === "compact") return origin.mode === "full" ? "Reclaiming disk space" : "Compacting the database";
  return `Deleting ${origin.label}`;
}

function failedTitle(origin: JobOrigin): string {
  if (origin.kind === "compact") {
    return origin.mode === "full" ? "Couldn't reclaim disk space." : "Couldn't compact the database.";
  }
  return "The cleanup didn't finish.";
}

function isCompact(r: unknown): r is CompactResult {
  return !!r && typeof r === "object" && "beforeBytes" in r && "afterBytes" in r;
}

/** Removed counts, the backup that ran first, and the database size before → after. */
function ResultLines({ origin, result, done }: { origin: JobOrigin; result?: StorageJobResult; done?: boolean }) {
  const run = result && !isCompact(result) ? result : null;
  const compact = isCompact(result) ? result : run?.compact;
  const removedCount = run?.removed.reduce((n, r) => n + r.count, 0) ?? 0;
  const removedBytes = run?.removed.reduce((n, r) => n + r.bytes, 0) ?? 0;

  return (
    <>
      {done && origin.kind !== "compact" && (
        <p className="font-semibold">
          {run
            ? `Removed ${removedCount.toLocaleString()} ${removedCount === 1 ? "item" : "items"} · ${formatBytes(removedBytes)}.`
            : "Done."}
        </p>
      )}
      {done && origin.kind === "compact" && (
        <p className="font-semibold">{origin.mode === "full" ? "Disk space reclaimed." : "Database compacted."}</p>
      )}
      {run?.backup &&
        (run.backup.ok ? (
          <p>Backed up first to this computer{run.backup.ref ? ` (${run.backup.ref})` : ""}.</p>
        ) : (
          <p>The backup before cleanup failed, so nothing was deleted{run.backup.error ? `: ${run.backup.error}` : "."}</p>
        ))}
      {compact && <CompactLine compact={compact} />}
    </>
  );
}

/**
 * The database's size before → after, measured. When the cleaned tables shrank but the folder
 * didn't — rewriting them writes the database's write-ahead log, which PGlite keeps (up to
 * 80 MB) for reuse — it says the space was freed inside the database and why the folder didn't
 * follow, instead of implying the disk got it back. A compaction that only tidied (the cleanup
 * removed too little of any table to be worth a rewrite) says the space is reused instead, and
 * a rewrite that rebuilt a search index says how long RanknestAI paused for it.
 */
function CompactLine({ compact }: { compact: CompactResult }) {
  if (compact.skipped) {
    return <p>The database wasn&apos;t compacted: {compact.skipped} What was removed stays removed.</p>;
  }
  const smaller = compact.beforeBytes - compact.afterBytes;
  const inside = (compact.tablesBeforeBytes ?? 0) - (compact.tablesAfterBytes ?? 0);
  // A cleanup's compaction that rewrote nothing: every table it changed was only tidied.
  const tidiedOnly = compact.mode === "vacuum" && !compact.tables?.length && !!compact.tidied?.length;
  let size: ReactNode;
  if (tidiedOnly) {
    size = (
      <>
        The space it freed will be reused for new data inside the database; Reclaim disk space gives it back to your
        disk.
        {smaller < 0 &&
          ` The database folder is ${formatBytes(compact.afterBytes)} (was ${formatBytes(compact.beforeBytes)}): tidying those tables grew its write-ahead log, which it keeps for reuse.`}
      </>
    );
  } else if (smaller > 0) {
    size = (
      <>
        Database {formatBytes(compact.beforeBytes)} → {formatBytes(compact.afterBytes)} ({formatBytes(smaller)} smaller on
        disk).
      </>
    );
  } else if (inside > 0) {
    size = (
      <>
        Freed {formatBytes(inside)} inside the database: the cleaned tables shrank by that much. The folder is{" "}
        {formatBytes(compact.afterBytes)} (was {formatBytes(compact.beforeBytes)}) because rewriting them grew the
        database&apos;s write-ahead log, which it keeps for reuse.
      </>
    );
  } else {
    size = (
      <>
        Database {formatBytes(compact.beforeBytes)} → {formatBytes(compact.afterBytes)}.
      </>
    );
  }
  const rebuilt = [...new Set((compact.rebuilt ?? []).map((t) => areaName(t)))];
  return (
    <>
      <p>{size}</p>
      {rebuilt.length > 0 && (
        <p>
          RanknestAI paused for {seconds(compact.pausedMs ?? 0)} while it rebuilt the search index of{" "}
          {rebuilt.join(" and ")}.
        </p>
      )}
      {compact.note && <p>{compact.note}</p>}
    </>
  );
}

/** "kb_chunks" → "the knowledge base", "brain_nodes" → "the Brain": what the user knows it as. */
function areaName(table: string): string {
  const label = STORAGE_AREA_LABELS[areaForTable(table)];
  return `the ${/^[A-Z][a-z]/.test(label) && !/^Brain/.test(label) ? label[0].toLowerCase() + label.slice(1) : label}`;
}

function seconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return `${s} ${s === 1 ? "second" : "seconds"}`;
}
