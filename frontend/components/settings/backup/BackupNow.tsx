"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  DESTINATION_LABELS,
  formatBytes,
  type ApiKeyProvider,
  type BackupOverview,
  type CreateBackupRequest,
  type CreateBackupResult,
  type DestinationId,
  type JobState,
  type SettingsSectionId,
} from "@/lib/backup/types";
import { backupApi } from "../api";
import { Button, Checkbox, Note, Panel, PassphraseField, SUBHEAD, formatDateTime } from "../ui";
import { ALL_PROVIDERS, DEFAULT_SECTIONS, SettingsPicker, buildSelection } from "./ExportSettings";
import {
  BusyNote,
  DESTINATION_ORDER,
  DestinationHint,
  DestinationName,
  JobProgress,
  asApiError,
  useJobFor,
  type DriveControl,
  type LocalControl,
} from "./shared";

/**
 * "Back up now": where to send it, optionally the encrypted settings, then the job's
 * progress and each destination's result inline.
 *
 * A backup started earlier (or from another window) is picked up from the overview's
 * activeJob, so leaving the page mid-backup and coming back shows the same progress.
 * Settings inside a backup are always passphrase-locked — the file may travel to Drive
 * or Supabase — so ticking them always asks for one.
 */

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export interface BackupNowHandle {
  /** Start with the panel's current choices, adding `extra` as a destination when it is ready. */
  start: (extra?: DestinationId) => void;
}

export function BackupNow({
  overview,
  drive,
  local,
  onFinished,
  ref,
}: {
  overview: BackupOverview;
  drive: DriveControl;
  local: LocalControl;
  /** A backup finished (any outcome): refresh the overview and lists. */
  onFinished: () => void;
  ref?: Ref<BackupNowHandle>;
}) {
  const statusOf = (id: DestinationId) => overview.destinations.find((d) => d.id === id);
  // The server's word for every destination, this computer included: a backups folder on an
  // unplugged drive is "unwritable", and a backup sent there would fail only after the export.
  const isReady = (id: DestinationId) => !!statusOf(id)?.ready;

  const [selected, setSelected] = useState<DestinationId[]>(["local"]);
  const [includeSettings, setIncludeSettings] = useState(false);
  const [sections, setSections] = useState<SettingsSectionId[]>(DEFAULT_SECTIONS);
  const [providers, setProviders] = useState<ApiKeyProvider[]>(ALL_PROVIDERS);
  const [passphrase, setPassphrase] = useState("");
  const [passValid, setPassValid] = useState(false);
  const [jobId, setJobId] = useState<string | null>(() =>
    overview.activeJob?.kind === "backup" ? overview.activeJob.id : null,
  );
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [busyJob, setBusyJob] = useState<JobState | null>(null);
  const [canceling, setCanceling] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const job = useJobFor<CreateBackupResult>(jobId);
  const running = !!jobId && (!job || job.status === "running");
  // Any heavy job that isn't the one this panel is showing (a cleanup, a restore being
  // prepared, or a scheduled backup that started after the page opened).
  const otherJob = overview.activeJob && overview.activeJob.id !== jobId ? overview.activeJob : null;
  const blocker = busyJob ?? otherJob;

  // Tell the page once per job when it ends, so the list and the summary refresh.
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (job && job.status !== "running" && reported.current !== job.id) {
      reported.current = job.id;
      onFinished();
    }
  }, [job, onFinished]);

  const destinations = selected.filter(isReady);
  const settingsOk = !includeSettings || (sections.length > 0 && passValid);
  const canStart = destinations.length > 0 && settingsOk && !running && !starting && !blocker;
  const onValid = useCallback((v: boolean) => setPassValid(v), []);

  const start = async (extra?: DestinationId) => {
    const dests = [...new Set([...destinations, ...(extra && isReady(extra) ? [extra] : [])])];
    if (!dests.length || !settingsOk || running || starting || blocker) {
      // Can't start as things stand: take the user to the panel that says why.
      const panel = panelRef.current;
      panel?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
      panel?.querySelector<HTMLElement>("input:not(:disabled), [data-backup-now]")?.focus({ preventScroll: true });
      return;
    }
    if (extra && !selected.includes(extra) && isReady(extra)) setSelected((s) => [...s, extra]);
    setStartError(null);
    setBusyJob(null);
    setStarting(true);
    try {
      const req: CreateBackupRequest = { destinations: dests, trigger: "manual" };
      if (includeSettings) req.settings = buildSelection(sections, providers, passphrase);
      const { jobId: id } = await backupApi.create(req);
      setJobId(id);
    } catch (err) {
      const e = asApiError(err);
      if (e.code === "busy") {
        const ov = await backupApi.overview().catch(() => null);
        if (ov?.activeJob) setBusyJob(ov.activeJob);
        else setStartError(e.message);
      } else setStartError(e.message);
    } finally {
      setStarting(false);
    }
  };

  useImperativeHandle(ref, () => ({ start: (extra?: DestinationId) => void start(extra) }));

  const cancel = async () => {
    if (!jobId) return;
    setCanceling(true);
    try {
      await backupApi.cancel(jobId);
    } catch {
      /* finished in the meantime — the poll shows the outcome */
    } finally {
      setCanceling(false);
    }
  };

  const toggle = (id: DestinationId, on: boolean) =>
    setSelected((s) => (on ? (s.includes(id) ? s : [...s, id]) : s.filter((x) => x !== id)));

  const result = job?.status === "done" ? job.result : undefined;

  return (
    <div ref={panelRef} id="backup-now" className="scroll-mt-[-44px]">
      <Panel
        title="Back up now"
        description="Everything RanknestAI keeps, every tool's data and files, in one file. Your Google sign-in is never included."
      >
        {blocker && (
          <BusyNote
            job={blocker}
            onDone={() => {
              setBusyJob(null);
              onFinished();
            }}
          />
        )}

        <fieldset className="min-w-0" disabled={running || starting}>
          <legend className={`mb-2.5 ${SUBHEAD}`}>Send it to</legend>
          <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr))]">
          {DESTINATION_ORDER.map((id) => {
            const ready = isReady(id);
            return (
              <div key={id}>
                <Checkbox
                  checked={ready && selected.includes(id)}
                  onChange={(on) => toggle(id, on)}
                  disabled={!ready || running || starting}
                  label={<DestinationName id={id} />}
                  hint={
                    !ready
                      ? undefined
                      : id === "local"
                        ? "Saved in your backups folder. Change it under Schedule below."
                        : id === "drive"
                          ? `The “RanknestAI Backups” folder in ${drive.status?.account?.email ?? "your Google Drive"}.`
                          : "Your own folder in your team's Supabase project. Other members can't open it, but whoever runs the project can: backups aren't encrypted, apart from any settings inside them."
                  }
                />
                {/* Outside the checkbox's <label>: the fix is a button or link of its own. */}
                {!ready && (
                  <p className="mt-1 pl-[22px] text-[11px] leading-4 text-ink2">
                    <DestinationHint status={statusOf(id)} drive={drive} local={local} />
                  </p>
                )}
              </div>
            );
          })}
          </div>
        </fieldset>

        <div className="mt-3.5 border-t border-line pt-3.5">
          <Checkbox
            checked={includeSettings}
            onChange={setIncludeSettings}
            disabled={running || starting}
            label="Include my settings (encrypted)"
            hint="API keys and preferences, locked with a passphrase you choose. You'll need it to restore them."
          />
          {includeSettings && (
            <div className="mt-3.5 space-y-3.5 sm:ml-[22px]">
              <SettingsPicker
                sections={sections}
                onSections={setSections}
                providers={providers}
                onProviders={setProviders}
                disabled={running || starting}
              />
              <div className="max-w-md">
                <PassphraseField
                  value={passphrase}
                  onChange={setPassphrase}
                  onValidChange={onValid}
                  mode="create"
                  label="Passphrase for the settings"
                />
              </div>
              <Note tone="warn">
                Anyone with this backup and its passphrase can read your API keys. Store it somewhere only you control.
              </Note>
            </div>
          )}
        </div>

        <div className="mt-3.5 flex flex-wrap items-center gap-3">
          <Button data-backup-now variant="primary" onClick={() => void start()} disabled={!canStart} busy={starting}>
            Back up now
          </Button>
          {!running && destinations.length === 0 && (
            <span className="text-[11px] text-ink2">
              {DESTINATION_ORDER.some(isReady)
                ? "Tick at least one place to send it."
                : "None of these places can take a backup right now. The fix is next to each one."}
            </span>
          )}
        </div>

        {jobId && (
          <div className="mt-4 space-y-3">
            {running && (
              <JobProgress job={job} label="Backing up" onCancel={() => void cancel()} canceling={canceling} />
            )}
            {job?.status === "canceled" && <Note tone="info">Backup canceled. Nothing was saved.</Note>}
            {job?.status === "error" && (
              <Note
                tone="error"
                action={
                  <Button onClick={() => void start()} disabled={!canStart}>
                    Retry
                  </Button>
                }
              >
                {job.error || "The backup didn't finish."}
              </Note>
            )}
            {result && <DeliveryList result={result} />}
          </div>
        )}
        {startError && (
          <Note
            tone="error"
            className="mt-4"
            action={
              <Button onClick={() => void start()} disabled={!canStart}>
                Retry
              </Button>
            }
          >
            {startError}
          </Note>
        )}
      </Panel>
    </div>
  );
}

function DeliveryList({ result }: { result: CreateBackupResult }) {
  const allOk = result.delivered.every((d) => d.ok);
  return (
    <Note tone={allOk ? "success" : "warn"}>
      <p className="font-semibold">
        {allOk ? "Backup finished" : "Backup made, but not every copy arrived"} · {formatBytes(result.archiveBytes)} ·{" "}
        {formatDateTime(result.manifest.createdAt)}
        {result.manifest.settings.included ? " · settings included" : ""}
      </p>
      <ul className="mt-1.5 space-y-1">
        {result.delivered.map((d) => (
          <li key={d.destination}>
            <StatusMark tone={d.ok ? "ok" : "bad"} wrap>
              <b className="font-semibold">{DESTINATION_LABELS[d.destination]}</b>: {d.ok ? "saved" : `not saved: ${d.error || "failed"}`}
            </StatusMark>
          </li>
        ))}
      </ul>
    </Note>
  );
}
