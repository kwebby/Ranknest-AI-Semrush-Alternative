"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FileUp, Lock, X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  BACKUP_EXT,
  DESTINATION_LABELS,
  FILE_AREAS,
  SETTINGS_SECTIONS,
  formatBytes,
  type BackupRecord,
  type DestinationId,
  type JobState,
  type RestoreInspectResult,
  type RestoreSource,
  type RestoreStageResult,
} from "@/lib/backup/types";
import { backupApi } from "../api";
import { launcherStatus, restoreAndRestart } from "../launcher";
import { CODE } from "../primitives";
import { Button, Checkbox, Delayed, Note, PassphraseField, ProgressBar, SUBHEAD, Skeleton, formatDateTime, formatRelative } from "../ui";
import {
  BusyNote,
  DESTINATION_ORDER,
  DestinationName,
  JobProgress,
  asApiError,
  canListDestination,
  plural,
  triggerLabel,
  useJobFor,
} from "./shared";

/**
 * Restore, as one modal usable from Settings and from first-run Onboarding:
 *
 *   choose a backup → check it (inspect job) → the plan: what it holds, what it leaves
 *   out, what gets replaced → optional settings passphrase → prepare (stage job) →
 *   "Ready. RanknestAI will restart to finish." → Restart now.
 *
 * Nothing live changes until Restart now: the server builds the restored data next to
 * the current data, and the launcher (scripts/start.mjs) stops the server, swaps it in and starts
 * it again, keeping the current data as a safety copy. "Not now" throws the prepared copy away.
 *
 * Without the launcher (`next start` run by hand) nothing can stop the server that has the database
 * open. The flow still checks a backup and shows its plan, but won't prepare one.
 *
 * The step is derived from the two jobs rather than stored, so a job that finishes while
 * the user is looking elsewhere still lands on the right screen.
 */

export interface RestoreStart {
  source: RestoreSource;
  label: string;
}

/** The areas a restore replaces wholesale, in plain words (FILE_AREAS + the database). */
const REPLACED_AREAS = ["Everything saved in the app's database: every tool's data", ...FILE_AREAS.map((a) => a.label)];

/** The five steps as the user sees them, and which of the flow's own states each one covers. */
const STEPS = ["Choose a backup", "Check it", "See what changes", "Prepare", "Restart"] as const;
const STEP_AT = { choose: 0, uploading: 1, inspecting: 1, plan: 2, staging: 3, done: 4 } as const;

export function RestoreFlow({
  initial,
  onClose,
  onBeforeRestart,
}: {
  /** Skip the chooser and check this backup straight away. */
  initial?: RestoreStart | null;
  onClose: () => void;
  /** Runs right before the app restarts (Onboarding marks itself finished here). */
  onBeforeRestart?: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [label, setLabel] = useState(initial?.label ?? "");
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [stageId, setStageId] = useState<string | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [includeSettings, setIncludeSettings] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [passError, setPassError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [busyJob, setBusyJob] = useState<JobState | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  /** A stage job that failed on the passphrase: the plan shows the error, not the job. */
  const [dismissedStage, setDismissedStage] = useState<string | null>(null);

  const inspectJob = useJobFor<RestoreInspectResult>(inspectId);
  const stageJob = useJobFor<RestoreStageResult>(stageId);

  /* ───────── derived step ───────── */

  let step: "choose" | "uploading" | "inspecting" | "plan" | "staging" | "done";
  let inspectFailure: string | null = null;
  let stageFailure: string | null = null;
  let stageCanceled = false;
  if (uploading) step = "uploading";
  else if (!inspectId) step = "choose";
  else if (!inspectJob || inspectJob.status === "running") step = "inspecting";
  else if (inspectJob.status !== "done" || !inspectJob.result) {
    step = "choose";
    inspectFailure = inspectJob.status === "canceled" ? null : inspectJob.error || "That backup couldn't be read.";
  } else if (!stageId || stageId === dismissedStage) step = "plan";
  else if (!stageJob || stageJob.status === "running") step = "staging";
  else if (stageJob.status === "done" && stageJob.result) step = "done";
  else {
    step = "plan";
    if (stageJob.status === "canceled") stageCanceled = true;
    else if (stageJob.errorCode === "bad_passphrase" || stageJob.errorCode === "passphrase_required") {
      // shown on the passphrase field below
    } else stageFailure = stageJob.error || "The restore couldn't be prepared.";
  }
  const stagePassError =
    step === "plan" && stageJob && stageJob.id !== dismissedStage && (stageJob.errorCode === "bad_passphrase" || stageJob.errorCode === "passphrase_required")
      ? "That passphrase doesn't unlock the settings in this backup."
      : null;

  const inspected = inspectJob?.status === "done" ? inspectJob.result ?? null : null;
  const busy = step === "uploading" || step === "inspecting" || step === "staging" || starting || restarting || discarding;
  // Null until the launcher has been asked, so the note about it doesn't flash.
  const [launched, setLaunched] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    launcherStatus()
      .then(() => alive && setLaunched(true))
      .catch(() => alive && setLaunched(false));
    return () => {
      alive = false;
    };
  }, []);
  const canCommit = launched === true;

  /* ───────── actions ───────── */

  const beginInspect = useCallback(async (source: RestoreSource, name: string) => {
    setChooseError(null);
    setPlanError(null);
    setPassError(null);
    setInspectId(null);
    setStageId(null);
    setDismissedStage(null);
    setLabel(name);
    setStarting(true);
    try {
      const { jobId } = await backupApi.inspect(source);
      setInspectId(jobId);
    } catch (err) {
      setInspectId(null);
      setChooseError(asApiError(err).message);
    } finally {
      setStarting(false);
    }
  }, []);

  // Opened with a backup already chosen (a row's "Restore…"): check it straight away.
  const initialRef = useRef(initial);
  useEffect(() => {
    const start = initialRef.current;
    if (!start) return;
    void Promise.resolve().then(() => beginInspect(start.source, start.label));
  }, [beginInspect]);

  const pickFile = () => {
    setChooseError(null);
    fileInput.current?.click();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(BACKUP_EXT)) {
      setChooseError(`That isn't a RanknestAI backup (${BACKUP_EXT}) file.`);
      return;
    }
    setChooseError(null);
    setUploading(file.name);
    try {
      const up = await backupApi.upload(file);
      setUploading(null);
      await beginInspect({ kind: "upload", ref: up.ref }, file.name);
    } catch (err) {
      setUploading(null);
      setChooseError(asApiError(err).message);
    }
  };

  const cancelJob = async (id: string | null) => {
    if (!id) return;
    setCanceling(true);
    try {
      await backupApi.cancel(id);
    } catch {
      /* the job may have just finished; the poll shows whichever it was */
    } finally {
      setCanceling(false);
    }
  };

  const stage = async () => {
    if (!inspected || !canCommit) return;
    setPlanError(null);
    setPassError(null);
    setBusyJob(null);
    if (stageId) setDismissedStage(stageId);
    setStarting(true);
    try {
      const { jobId } = await backupApi.stage({
        token: inspected.token,
        settings: includeSettings ? { passphrase } : undefined,
      });
      setStageId(jobId);
    } catch (err) {
      const e = asApiError(err);
      if (e.code === "busy") {
        const ov = await backupApi.overview().catch(() => null);
        if (ov?.activeJob) setBusyJob(ov.activeJob);
        else setPlanError(e.message);
      } else if (e.code === "bad_passphrase" || e.code === "passphrase_required") {
        setPassError("That passphrase doesn't unlock the settings in this backup.");
      } else setPlanError(e.message);
    } finally {
      setStarting(false);
    }
  };

  const backToChoose = () => {
    if (inspected) void backupApi.discard({ token: inspected.token }).catch(() => null);
    setInspectId(null);
    setStageId(null);
    setDismissedStage(null);
    setIncludeSettings(false);
    setPassphrase("");
    setPlanError(null);
    setPassError(null);
  };

  /** Leave: throw away whatever was downloaded or prepared, then close. */
  const close = useCallback(async () => {
    if (busy) return;
    const stagingId = step === "done" ? stageJob?.result?.stagingId : undefined;
    const token = inspected?.token;
    if (stagingId || token) {
      setDiscarding(true);
      await backupApi.discard(stagingId ? { stagingId, token } : { token }).catch(() => null);
      setDiscarding(false);
    }
    onClose();
  }, [busy, step, stageJob, inspected, onClose]);

  const restart = async () => {
    const stagingId = stageJob?.result?.stagingId;
    if (!stagingId) return;
    setRestartError(null);
    setRestarting(true);
    onBeforeRestart?.();
    try {
      await restoreAndRestart(stagingId);
      // The whole page is from before the restore. BackupNotices says how it went after the reload.
      window.location.reload();
    } catch (err) {
      setRestartError(asApiError(err).message);
      setRestarting(false);
    }
  };

  /* ───────── focus: trap inside, Escape closes when idle, give focus back ───────── */

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = dialogRef.current;
    node?.focus();
    return () => {
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  // Focus follows the step. The control that had it (Prepare restore, a row's Restore…) is
  // usually gone after a step change, which leaves focus on <body> behind the overlay — and the
  // next Tab in the page's sidebar. A control inside the dialog that already has focus (the
  // passphrase field coming back with an error) keeps it.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const node = dialogRef.current;
    if (!node) return;
    const active = document.activeElement;
    if (active && active !== node && node.contains(active)) return;
    (node.querySelector<HTMLElement>("[data-step-focus]:not(:disabled)") ?? node).focus();
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const node = dialogRef.current;
      if (!node) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (!busy) void close();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(
        node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // Focus is outside the dialog (its control just unmounted): pull it back in.
      if (!node.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, close]);

  /* ───────── render ───────── */

  let body: ReactNode;
  if (step === "choose") {
    body = (
      <ChooseStep
        onPickFile={pickFile}
        onPickRecord={(r) => void beginInspect({ kind: r.destination, ref: r.ref }, r.name)}
        starting={starting}
        error={chooseError ?? inspectFailure}
      />
    );
  } else if (step === "uploading") {
    body = (
      <div className="space-y-3">
        <p className="text-xs text-ink">Uploading {uploading}…</p>
        <ProgressBar pct={null} label="Uploading the backup" />
      </div>
    );
  } else if (step === "inspecting") {
    body = (
      <div className="space-y-3">
        <p className="text-xs leading-[18px] text-ink">
          Checking <b className="break-all font-semibold">{label}</b>. Nothing on this computer changes yet.
        </p>
        <JobProgress
          job={inspectJob ?? { phase: "Opening the backup…", pct: null, cancelable: false, status: "running" }}
          label="Checking the backup"
          onCancel={() => void cancelJob(inspectId)}
          canceling={canceling}
        />
      </div>
    );
  } else if (step === "plan" && inspected) {
    body = (
      <PlanStep
        inspected={inspected}
        label={label}
        includeSettings={includeSettings}
        setIncludeSettings={setIncludeSettings}
        passphrase={passphrase}
        setPassphrase={(v) => {
          setPassphrase(v);
          setPassError(null);
          if (stageId) setDismissedStage(stageId);
        }}
        passError={passError ?? stagePassError}
        error={planError ?? stageFailure}
        canceled={stageCanceled}
        busyJob={busyJob}
        onBusyDone={() => setBusyJob(null)}
        noLauncher={launched === false}
      />
    );
  } else if (step === "staging") {
    body = (
      <div className="space-y-3">
        <p className="text-xs leading-[18px] text-ink">
          Preparing the restored data next to your current data. Your current data isn&apos;t touched until you restart.
        </p>
        <JobProgress
          job={stageJob ?? { phase: "Starting…", pct: null, cancelable: false, status: "running" }}
          label="Preparing the restore"
          onCancel={() => void cancelJob(stageId)}
          canceling={canceling}
        />
      </div>
    );
  } else if (step === "done" && stageJob?.result) {
    const r = stageJob.result;
    body = (
      <div className="space-y-4">
        <Note tone="success">
          <p className="font-semibold">Ready. RanknestAI will restart to finish.</p>
          <p className="mt-0.5">Restoring the backup from {formatDateTime(r.backupCreatedAt)}.</p>
        </Note>
        {r.warnings && r.warnings.length > 0 && (
          <Note tone="warn">
            <ul className={r.warnings.length > 1 ? "list-disc space-y-0.5 pl-4" : ""}>
              {r.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Note>
        )}
        {r.replaces.length > 0 && (
          <div>
            <h3 className={`mb-2 ${SUBHEAD}`}>What the restart does</h3>
            <ul className="space-y-2 text-xs">
              {r.replaces.map((item) => (
                <li key={item.label} className="flex flex-wrap justify-between gap-x-3 rounded-[5px] bg-raise px-2 py-1.5">
                  <span className="text-ink">{item.label}</span>
                  <span className="text-ink2">{item.detail}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {restarting && (
          <div role="status">
            <p className="mb-2 text-xs text-ink">Restarting. This page comes back by itself. Keep it open.</p>
            <ProgressBar pct={null} label="Restarting RanknestAI" />
          </div>
        )}
        {restartError && <Note tone="error">{restartError}</Note>}
      </div>
    );
  }

  let footer: ReactNode = null;
  if (step === "choose") {
    footer = (
      <Button variant="quiet" onClick={() => void close()}>
        Close
      </Button>
    );
  } else if (step === "plan" && inspected) {
    footer = (
      <>
        <Button variant="quiet" onClick={backToChoose} disabled={starting}>
          Choose another backup
        </Button>
        {inspected.compatible && (
          <Button
            variant="primary"
            onClick={() => void stage()}
            busy={starting}
            disabled={!canCommit || (includeSettings && !passphrase) || !!busyJob}
          >
            Prepare restore
          </Button>
        )}
      </>
    );
  } else if (step === "done") {
    footer = (
      <>
        <Button variant="quiet" onClick={() => void close()} busy={discarding} disabled={restarting}>
          Not now
        </Button>
        {canCommit && (
          <Button data-step-focus variant="primary" onClick={() => void restart()} busy={restarting}>
            Restart now
          </Button>
        )}
      </>
    );
  }

  const dialog = (
    <div
      className="rn-scrim z-[210] flex items-center justify-center p-4"
      role="presentation"
      onClick={() => {
        if (!busy) void close();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="rn-dialog flex max-h-full w-full max-w-[720px] flex-col overflow-hidden focus:outline-none"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
          <h2 id={titleId} className="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-ink">
            Restore from a backup
          </h2>
          <button
            type="button"
            onClick={() => void close()}
            disabled={busy}
            aria-label={step === "done" ? "Not now, and discard the prepared restore" : "Close"}
            title={step === "done" ? "Not now, and discard the prepared restore" : "Close"}
            className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon"
          >
            <X aria-hidden />
          </button>
        </div>
        <ol aria-label="Steps" className="flex shrink-0 flex-wrap gap-x-3.5 gap-y-1.5 border-b border-line px-4 py-2.5 text-xs">
          {STEPS.map((name, i) => {
            const at = STEP_AT[step];
            return (
              <li key={name} aria-current={i === at ? "step" : undefined} className={i === at ? "font-medium text-ink" : "text-ink2"}>
                <StatusMark tone={i < at ? "ok" : i === at ? "mid" : "off"}>
                  {name}
                  {i < at && <span className="sr-only"> (done)</span>}
                </StatusMark>
              </li>
            );
          })}
        </ol>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{body}</div>
        {footer && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
            {footer}
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          accept={BACKUP_EXT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );

  return typeof document === "undefined" ? null : createPortal(dialog, document.body);
}

/* ───────────────────────────── choose ───────────────────────────── */

function ChooseStep({
  onPickFile,
  onPickRecord,
  starting,
  error,
}: {
  onPickFile: () => void;
  onPickRecord: (r: BackupRecord) => void;
  starting: boolean;
  error: string | null;
}) {
  const [records, setRecords] = useState<BackupRecord[] | null>(null);
  const [pending, setPending] = useState<DestinationId[]>([]);
  const [listProblem, setListProblem] = useState(false);
  const [localProblem, setLocalProblem] = useState<string | null>(null);

  // Offer the backups this computer can already reach: the local folder, Drive and Supabase,
  // each when the server says its backups can be listed — a backups folder that can be read
  // but no longer written to still holds restorable backups. A destination that fails is simply
  // left out; the backups folder gets a word about why, since an unreadable one would otherwise
  // look empty. Each destination's backups join the list as soon as it answers: an unreachable
  // Google Drive can take minutes to give up, and must not hold back this computer's backups.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const ov = await backupApi.overview();
        if (!alive) return;
        const statusOf = (id: DestinationId) => ov.destinations.find((d) => d.id === id);
        const listable = DESTINATION_ORDER.filter((id) => canListDestination(statusOf(id)));
        const local = statusOf("local");
        setLocalProblem(
          !local || local.ready
            ? null
            : canListDestination(local)
              ? "New backups can't be saved in the backups folder on this computer right now, but the ones already in it are listed below and can be restored."
              : local.message || "The backups folder on this computer can't be read right now.",
        );
        if (listable.length === 0) {
          setRecords([]);
          return;
        }
        setPending(listable);
        for (const id of listable) {
          void backupApi
            .list(id)
            .then((r) => r.records)
            .catch((): BackupRecord[] => [])
            .then((found) => {
              if (!alive) return;
              setRecords((cur) => [...(cur ?? []), ...found].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
              setPending((p) => p.filter((d) => d !== id));
            });
        }
      } catch {
        if (!alive) return;
        setListProblem(true);
        setRecords([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="space-y-4">
      <p className="text-xs leading-[18px] text-ink2">
        Choose a <code className={CODE}>{BACKUP_EXT}</code> file.
        RanknestAI checks it and shows you exactly what it would replace before anything changes.
      </p>
      <Button data-step-focus variant="primary" onClick={onPickFile} busy={starting}>
        <FileUp aria-hidden /> Choose a backup file…
      </Button>
      {error && <Note tone="error">{error}</Note>}

      <div>
        <h3 className={`mb-2 ${SUBHEAD}`}>Or one of your backups</h3>
        {localProblem && <p className="mb-2 text-xs leading-[18px] text-ink2">{localProblem}</p>}
        {records === null ? (
          <Delayed>
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </Delayed>
        ) : records.length === 0 ? (
          pending.length === 0 && (
            <p className="text-xs text-ink2">
              {listProblem ? "Your saved backups couldn't be listed right now." : "No backups on this computer or your connected services yet."}
            </p>
          )
        ) : (
          <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {records.slice(0, 30).map((r) => (
              <li key={`${r.destination}:${r.ref}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-ink" title={r.name}>
                    {r.name}
                  </p>
                  <p className="text-[11px] leading-[18px] text-ink2">
                    <DestinationName id={r.destination} /> ·{" "}
                    <time dateTime={r.createdAt} title={formatDateTime(r.createdAt)}>
                      {formatRelative(r.createdAt)}
                    </time>{" "}
                    · {formatBytes(r.sizeBytes)}
                  </p>
                </div>
                <Button aria-label={`Restore ${r.name} from ${DESTINATION_LABELS[r.destination]}…`} onClick={() => onPickRecord(r)} disabled={starting}>
                  Restore…
                </Button>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <Delayed>
            <p role="status" className="mt-2 text-xs text-ink2">
              Still checking {pending.map((id) => (id === "local" ? "the backups folder on this computer" : DESTINATION_LABELS[id])).join(" and ")}…
            </p>
          </Delayed>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────────── plan ───────────────────────────── */

function PlanStep({
  inspected,
  label,
  includeSettings,
  setIncludeSettings,
  passphrase,
  setPassphrase,
  passError,
  error,
  canceled,
  busyJob,
  onBusyDone,
  noLauncher,
}: {
  inspected: RestoreInspectResult;
  label: string;
  includeSettings: boolean;
  setIncludeSettings: (v: boolean) => void;
  passphrase: string;
  setPassphrase: (v: string) => void;
  passError: string | null;
  error: string | null;
  canceled: boolean;
  busyJob: JobState | null;
  onBusyDone: () => void;
  /** The server was started without the launcher, so nothing can restart it to finish a restore. */
  noLauncher: boolean;
}) {
  const m = inspected.manifest;
  const areas = [...m.areas].filter((a) => a.bytes > 0 || (a.rows ?? 0) > 0 || (a.files ?? 0) > 0).sort((a, b) => b.bytes - a.bytes);
  const settingsLabels = m.settings.sections.map((id) => SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? id);

  const fact = (term: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="text-[11px] text-ink2">{term}</dt>
      <dd className="mt-0.5 text-[13px] font-semibold leading-[18px] text-ink">{value}</dd>
    </div>
  );

  return (
    <div className="space-y-5">
      <div>
        <h3 className={`break-all ${SUBHEAD}`}>{label}</h3>
        <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-3 rounded-md bg-raise px-3 py-2.5 sm:grid-cols-4">
          {fact(
            "Made",
            <time dateTime={m.createdAt} title={formatRelative(m.createdAt)}>
              {formatDateTime(m.createdAt)}
            </time>,
          )}
          {fact("App version", m.appVersion)}
          {fact("Size", <span title={`${formatBytes(m.totalBytes)} unpacked`}>{formatBytes(inspected.archiveBytes)}</span>)}
          {fact("Kind", triggerLabel(m.trigger))}
        </dl>
      </div>

      {!inspected.compatible && (
        <Note tone="error">
          <p className="font-semibold">This backup can&apos;t be restored on this computer.</p>
          <ul className="mt-1 list-disc pl-4">
            {(inspected.problems.length ? inspected.problems : ["It isn't compatible with this version of RanknestAI."]).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Note>
      )}

      {inspected.compatible && noLauncher && (
        <Note tone="info">
          To finish a restore, RanknestAI has to restart itself. Stop it, start it with <code className={CODE}>npm start</code>, and
          choose Restore from a backup again.
        </Note>
      )}

      {/* Side by side when there's room: what the backup holds, then what it leaves out and replaces. */}
      <div className="grid items-start gap-x-7 gap-y-5 sm:grid-cols-2">
      {areas.length > 0 && (
        <div>
          <h3 className={`mb-1 ${SUBHEAD}`}>What&apos;s in it</h3>
          <ul className="divide-y divide-line text-xs">
            {areas.map((a) => (
              <li key={a.id} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0 text-ink">{a.label}</span>
                <span className="shrink-0 text-[11px] text-ink2">
                  {a.rows != null ? `${plural(a.rows, "row")} · ` : ""}
                  {a.files != null ? `${plural(a.files, "file")} · ` : ""}
                  {formatBytes(a.bytes)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
        <div className="space-y-5">
      {m.excluded.length > 0 && (
        <div>
          <h3 className={`mb-1.5 ${SUBHEAD}`}>Not in this backup</h3>
          <ul className="list-disc space-y-1 pl-4 text-xs leading-[18px] text-ink2">
            {m.excluded.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
          {inspected.compatible && (
          <div>
            <h3 className={`mb-1.5 ${SUBHEAD}`}>What will be replaced</h3>
            <ul className="list-disc space-y-1 pl-4 text-xs leading-[18px] text-ink2">
              {REPLACED_AREAS.map((a) => (
                <li key={a}>{a}</li>
              ))}
              {includeSettings && <li>Your settings and API keys</li>}
            </ul>
            <p className="mt-2 text-xs font-medium leading-[18px] text-ink">
              Your current data will be kept as a safety copy.{" "}
              {includeSettings
                ? "Your Google sign-in stays connected as long as the restored settings use this computer's Google OAuth client. If they name a different one, you'll need to connect Google again afterwards."
                : "Your Google sign-in stays connected."}
            </p>
          </div>
          )}
        </div>
      </div>

      {inspected.compatible && (
        <>
          {m.settings.included && (
            <div className="space-y-3 border-t border-line pt-3.5">
              <Checkbox
                checked={includeSettings}
                onChange={setIncludeSettings}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="size-3.5 text-ink2" aria-hidden /> Also restore my
                    settings and API keys
                  </span>
                }
                hint={`Locked with the passphrase chosen when this backup was made${settingsLabels.length ? ` · ${settingsLabels.join(", ")}` : ""}.`}
              />
              {includeSettings && (
                <div className="max-w-sm">
                  <PassphraseField
                    value={passphrase}
                    onChange={setPassphrase}
                    mode="unlock"
                    label="Backup passphrase"
                    autoFocus={!!passError}
                  />
                  {passError && (
                    <p role="alert" className="mt-1.5 text-xs text-ink">
                      <StatusMark tone="bad" wrap>
                        {passError}
                      </StatusMark>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {busyJob && <BusyNote job={busyJob} onDone={onBusyDone} />}
          {canceled && <Note tone="info">Preparing the restore was canceled. Nothing changed.</Note>}
          {error && <Note tone="error">{error}</Note>}
        </>
      )}
    </div>
  );
}
