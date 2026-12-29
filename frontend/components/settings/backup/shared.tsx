"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { DESTINATION_LABELS } from "@/lib/backup/types";
import type { BackupTrigger, DestinationId, DestinationStatus, DriveStatus, JobKind, JobState } from "@/lib/backup/types";
import { ApiError, backupApi, useJob } from "../api";
import { INPUT_CLASS } from "../primitives";
import { Button, ConfirmDialog, Note, ProgressBar } from "../ui";

/**
 * Pieces the Backup & restore components share: job progress, the "another job is
 * running" state, the one-line reason a destination is not ready (with the action that
 * fixes it), and opening Google's consent screen for Drive.
 */

export const DESTINATION_ORDER: DestinationId[] = ["local", "drive", "supabase"];

/** A place's name with its own icon. `untrusted`: only an icon the app already has, so naming a place never contacts it. */
export function DestinationName({ id }: { id: DestinationId }) {
  return (
    <span className="inline-flex min-h-[18px] items-center gap-1.5">
      {id === "drive" && <BrandIcon name="google" size={18} showTitle={false} />}
      {id === "supabase" && <SiteIcon site="supabase.com" size={16} untrusted />}
      {DESTINATION_LABELS[id]}
    </span>
  );
}

export function asApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(err instanceof Error ? err.message : "Something went wrong.", "internal", 0);
}

export function triggerLabel(trigger: BackupTrigger | undefined): string {
  if (trigger === "scheduled") return "Scheduled";
  if (trigger === "before-cleanup") return "Before cleanup";
  if (trigger === "manual") return "Manual";
  return "—";
}

/** "1 row", "1,280 rows". `many` for the irregular ones ("1 copy" / "2 copies"). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Only what the user needs to act on: never an absolute path when a name will do. */
export function fileNameOf(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** The job's state, but only once it is the job we asked about (useJob keeps the last one until the first poll). */
export function useJobFor<R>(jobId: string | null): JobState<R> | null {
  const job = useJob<R>(jobId);
  return job && job.id === jobId ? job : null;
}

/* ───────────────────────────── progress ───────────────────────────── */

/** Phase line + bar + Cancel (only while the job still allows it). */
export function JobProgress({
  job,
  label,
  onCancel,
  canceling,
}: {
  job: Pick<JobState, "phase" | "pct" | "cancelable" | "status"> | null;
  label: string;
  onCancel?: () => void;
  canceling?: boolean;
}) {
  const pct = job?.pct ?? null;
  return (
    <div className="space-y-2" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="min-w-0 font-medium text-ink">{job?.phase || `${label}…`}</span>
        <span className="flex items-center gap-2">
          {pct !== null && <span className="text-ink2">{Math.round(pct)}%</span>}
          {onCancel && job?.cancelable && job.status === "running" && (
            <Button variant="quiet" onClick={onCancel} busy={canceling}>
              Cancel
            </Button>
          )}
        </span>
      </div>
      <ProgressBar pct={pct} label={label} />
    </div>
  );
}

const KIND_LABEL: Record<JobKind, string> = {
  backup: "A backup is running",
  "restore-inspect": "A backup is being checked",
  "restore-stage": "A restore is being prepared",
  cleanup: "Cleanup is running",
  compact: "The database is being compacted",
};

/**
 * The 409 "busy" state: another heavy job (backup, restore, cleanup, compact) owns the
 * database. Shows that job's live progress and tells the parent when it has finished so
 * the blocked action can be offered again.
 */
export function BusyNote({ job, onDone }: { job: JobState; onDone?: () => void }) {
  const live = useJobFor(job.id);
  const current = live ?? job;
  const doneRef = useRef(false);
  useEffect(() => {
    if (current.status !== "running" && !doneRef.current) {
      doneRef.current = true;
      onDone?.();
    }
  }, [current.status, onDone]);
  return (
    <Note tone="info" className="mb-4">
      <p className="font-semibold">Another backup, restore or cleanup is running.</p>
      <p className="mb-2">{KIND_LABEL[current.kind]}. This can start as soon as it finishes.</p>
      <JobProgress job={current} label={KIND_LABEL[current.kind]} />
    </Note>
  );
}

/* ───────────────────────────── destinations ───────────────────────────── */

/** Google Drive's detail plus the actions that fix it, handed to every panel that names Drive. */
export interface DriveControl {
  status: DriveStatus | null;
  /** Open Google's consent screen for the Drive permission. */
  connect: () => void;
  /** Waiting for the user to finish in the browser. */
  waiting: boolean;
  /** Ask again (after turning the Drive API on in Google Cloud). */
  recheck: () => void;
  rechecking: boolean;
}

/**
 * The fixes for a backups folder this computer can't use (an unplugged drive, a folder that
 * lost its permissions). `changeFolder` is missing where it can't be offered; `useDefault` only when a custom folder is set. `recheck` asks the
 * server again — the user may just have plugged the drive back in.
 */
export interface LocalControl {
  changeFolder?: () => void;
  useDefault?: () => void;
  recheck?: () => void;
  rechecking?: boolean;
  busy: boolean;
}

/** Destination states in which listing cannot work, for a server that doesn't say `listable`. */
const CANNOT_LIST = new Set(["not_connected", "needs_scope", "api_disabled", "not_configured", "signed_out", "needs_setup", "paused", "unreachable"]);

/**
 * Whether a destination's existing backups can be listed (and so restored), which is not the
 * same as whether it can take a new one: a backups folder that turned read-only still holds
 * restorable backups. The server says so in `listable`. Without it a backups folder follows
 * `ready` (the contract's default: one it can't use would list as empty), and Drive or
 * Supabase are listed unless their state rules it out — a full Drive still lists.
 */
export function canListDestination(status: DestinationStatus | undefined): boolean {
  if (!status) return false;
  if (status.listable !== undefined) return status.listable;
  return status.id === "local" ? status.ready : !CANNOT_LIST.has(status.state);
}

const linkCls =
  "inline-flex cursor-pointer items-center gap-1 rounded font-medium text-acc-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-50";

/** Opens a URL in a new tab. */
export function openOutside(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

export function ExternalButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <button type="button" className={linkCls} onClick={() => openOutside(href)}>
      {children}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </button>
  );
}

/**
 * Why a destination cannot take a backup right now, in one line, plus the action that
 * fixes it. Returns null when the destination is ready.
 */
export function DestinationHint({
  status,
  drive,
  local,
}: {
  status: DestinationStatus | undefined;
  drive: DriveControl;
  local?: LocalControl;
}) {
  if (!status || status.ready) return null;
  if (status.id === "local") {
    return (
      <span>
        {status.message ?? "RanknestAI can't write to the backups folder. Choose another folder for backups."}
        {local?.changeFolder && (
          <>
            {" "}
            <button type="button" className={linkCls} onClick={local.changeFolder} disabled={local.busy}>
              Change folder…
            </button>
          </>
        )}
        {local?.useDefault && (
          <>
            {" "}
            <button type="button" className={linkCls} onClick={local.useDefault} disabled={local.busy}>
              Use the default folder
            </button>
          </>
        )}
        {local?.recheck && (
          <>
            {" "}
            <button type="button" className={linkCls} onClick={local.recheck} disabled={local.busy || local.rechecking}>
              {local.rechecking ? "Checking…" : "Check again"}
            </button>
          </>
        )}
      </span>
    );
  }

  if (status.id === "drive") {
    const connect = (
      <button type="button" className={linkCls} onClick={drive.connect} disabled={drive.waiting}>
        {drive.waiting ? "Waiting for Google…" : "Connect Google Drive"}
      </button>
    );
    const recheck = (
      <button type="button" className={linkCls} onClick={drive.recheck} disabled={drive.rechecking}>
        {drive.rechecking ? "Checking…" : "Check again"}
      </button>
    );
    switch (status.state) {
      case "not_connected":
        return <span>Google isn&apos;t connected on this computer. {connect}</span>;
      case "needs_scope":
        return <span>RanknestAI needs your permission to save backups to Google Drive. {connect}</span>;
      case "api_disabled":
        return (
          <span>
            The Google Drive API is turned off in your Google Cloud project.{" "}
            {drive.status?.enableApiUrl ? <ExternalButton href={drive.status.enableApiUrl}>Turn it on</ExternalButton> : null}{" "}
            {recheck}
          </span>
        );
      case "quota":
        return <span>Your Google Drive is full — free up space there, or back up somewhere else.</span>;
      default:
        return (
          <span>
            {status.message ?? "Google Drive can't be reached right now."} {recheck}
          </span>
        );
    }
  }

  const team = (
    <Link href="/settings/team" className={linkCls}>
      Open Team &amp; sync
    </Link>
  );
  const why: Record<string, string> = {
    not_configured: "Connect your own Supabase project to back up there.",
    signed_out: "Supabase didn't accept the saved e-mail and password.",
    needs_setup: "Your Supabase project needs its one-time setup.",
    paused: "Your Supabase project is paused — resume it in the Supabase dashboard.",
    unreachable: "Supabase can't be reached right now.",
    restricted: "Your Supabase project is over its plan limits, so uploads are blocked.",
  };
  return (
    <span>
      {why[status.state] ?? status.message ?? "Supabase isn't ready."} {team}
    </span>
  );
}

/* ───────────────────────────── Google Drive connect ───────────────────────────── */

/**
 * "Connect Google Drive": Google's consent screen opens in a new tab, and this page polls GET /api/backup/drive (every 3 s,
 * for up to 3 minutes) until Drive reports ready.
 */
export function useDriveConnect(onConnected: (status: DriveStatus) => void) {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const connect = useCallback(
    (drive: DriveStatus | null) => {
      setProblem(null);
      const raw = drive?.connectUrl;
      if (!raw) {
        setProblem(
          drive
            ? drive.message || "Google sign-in isn't set up yet — add your Google OAuth client under API keys & models first."
            : "Couldn't check Google Drive just now. Reload this page and try again.",
        );
        return;
      }
      const url = raw.startsWith("/") ? `${window.location.origin}${raw}` : raw;
      openOutside(url);
      setWaiting(true);
      if (timer.current) clearInterval(timer.current);
      const startedAt = Date.now();
      timer.current = setInterval(async () => {
        if (Date.now() - startedAt > 3 * 60_000) {
          if (timer.current) clearInterval(timer.current);
          setWaiting(false);
          setProblem("Didn't hear back from Google. Finish in the other tab, then try Connect again.");
          return;
        }
        try {
          const next = await backupApi.drive();
          if (next.state === "ready") {
            if (timer.current) clearInterval(timer.current);
            setWaiting(false);
            onConnected(next);
          }
        } catch {
          /* keep polling — the local server may be busy */
        }
      }, 3000);
    },
    [onConnected],
  );

  return { connect, waiting, problem };
}

/** Asks for the full path of a folder on this computer. A browser page can't open a folder picker that gives one. */
export function FolderDialog({ current, busy, onSave, onCancel }: { current: string | null; busy: boolean; onSave: (dir: string) => void; onCancel: () => void }) {
  const [dir, setDir] = useState(current ?? "");
  const id = useId();
  const ready = dir.trim().length > 0;
  return (
    <ConfirmDialog
      title="Choose the backups folder"
      tone="primary"
      confirmLabel="Use this folder"
      busy={busy}
      onConfirm={() => ready && onSave(dir.trim())}
      onCancel={onCancel}
      detail={<p>New backups go here. It&apos;s created if it isn&apos;t there yet. Backups already made stay where they are.</p>}
    >
      <label htmlFor={id} className="mt-3 block text-xs font-medium text-ink">
        Full path of the folder
      </label>
      <input
        id={id}
        value={dir}
        onChange={(e) => setDir(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && ready) onSave(dir.trim());
        }}
        placeholder="/Volumes/Backups/RanknestAI"
        spellCheck={false}
        autoComplete="off"
        className={`${INPUT_CLASS} mt-1.5 w-full font-mono text-[11px]`}
      />
    </ConfirmDialog>
  );
}
