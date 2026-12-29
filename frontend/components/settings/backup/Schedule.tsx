"use client";

import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  DESTINATION_LABELS,
  formatBytes,
  type BackupConfig,
  type BackupOverview,
  type DestinationId,
} from "@/lib/backup/types";
import { backupApi } from "../api";
import { INPUT_CLASS } from "../primitives";
import { Button, Checkbox, Note, Panel, SUBHEAD, Segmented, formatDateTime, formatRelative } from "../ui";
import { DESTINATION_ORDER, DestinationHint, DestinationName, FolderDialog, asApiError, triggerLabel, type DriveControl, type LocalControl } from "./shared";

/**
 * Automatic backups: how often, where to, how many to keep, and which folder on this
 * computer. Every change saves on its own (PUT /api/backup/config) and says so inline —
 * there is no separate Save button to forget.
 *
 * The scheduler lives in the app's local server, so it only runs while RanknestAI is open
 * (it catches up shortly after launch), and it never includes settings: those need a
 * passphrase, and nobody is there to type one at 3 am. The panel says both plainly.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

type Freq = "off" | "daily" | "weekly";

export interface NextRun {
  /** One line for the summary strip and the panel's "Next:". */
  text: string;
  /** The exact time, for a tooltip. */
  title?: string;
  /** Scheduled destinations whose scheduled backups keep failing, with the newest error and the next try. */
  failing: { id: DestinationId; label: string; error: string; since: string; retry: string }[];
}

/** A server message as a sentence, so the text after it doesn't run on. */
function asSentence(message: string): string {
  const t = message.trim();
  return !t || /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** "Google Drive", "Google Drive and Supabase", "A, B and C". */
function joinNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "within the hour" (due now — the hourly check starts it), "at 18:00", "tomorrow at 09:00", "on Tue, 30 Sep at 09:00". */
function when(ms: number): string {
  if (ms <= Date.now() + 60_000) return "within the hour";
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY_MS);
  if (days === 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  return `on ${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} at ${time}`;
}

function fromNow(ms: number): string {
  if (ms <= Date.now() + 60_000) return "Due — within the hour";
  const days = Math.round((ms - Date.now()) / DAY_MS);
  const hours = Math.round((ms - Date.now()) / 3_600_000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  return days >= 1 ? rtf.format(days, "day") : rtf.format(Math.max(1, hours), "hour");
}

/**
 * When the next scheduled backup runs, for the summary strip and this panel — as the server's
 * scheduler sees it (BackupOverview.schedule), because only it knows about retries: a place
 * that keeps failing is named with its error and when it is retried, instead of a "within the
 * hour" that would stay true for as long as the failure lasts.
 */
export function nextScheduledRun(overview: BackupOverview): NextRun {
  const { config, schedule } = overview;
  if (!config.schedule.enabled) return { text: "Off", failing: [] };
  if (!schedule) {
    // Only between switching the schedule on and the overview being re-read.
    const last = Date.parse(config.schedule.lastRunAt ?? "");
    const every = config.schedule.frequency === "daily" ? DAY_MS : 7 * DAY_MS;
    return Number.isFinite(last)
      ? { text: fromNow(last + every), title: formatDateTime(new Date(last + every).toISOString()), failing: [] }
      : { text: "Due — within the hour", failing: [] };
  }
  const next = schedule.nextRunAt ? Date.parse(schedule.nextRunAt) : NaN;
  const retrying = schedule.retrying.filter((id) => schedule.failing.some((f) => f.id === id));
  const failing = schedule.failing.map((f) => ({
    id: f.id,
    label: DESTINATION_LABELS[f.id] ?? f.id,
    error: f.error,
    since: f.since,
    // A failing place the next run is not a retry for is tried again after it, at its own back-off.
    retry: retrying.includes(f.id) && Number.isFinite(next) ? `retrying ${when(next)}` : "retried automatically later",
  }));
  if (!Number.isFinite(next)) return { text: "Nothing scheduled", failing };
  const title = formatDateTime(schedule.nextRunAt);
  if (retrying.length) {
    return { text: `${joinNames(retrying.map((id) => DESTINATION_LABELS[id] ?? id))} failed — retrying ${when(next)}`, title, failing };
  }
  return { text: fromNow(next), title, failing };
}

function joinPath(dir: string, leaf: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${leaf}`;
}

type ConfigPatch = Parameters<typeof backupApi.updateConfig>[0];

export function Schedule({
  overview,
  drive,
  local,
  dataDir,
  onConfig,
}: {
  overview: BackupOverview;
  drive: DriveControl;
  /** The page's backups-folder control; its "Check again" is reused here. */
  local?: LocalControl;
  /** The RanknestAI data folder, when known, to show where the default backups folder is. */
  dataDir: string | null;
  /** `patch` is what was saved, so the page can tell a folder save (even of the same folder) from the rest. */
  onConfig: (config: BackupConfig, patch?: ConfigPatch) => void;
}) {
  const config = overview.config;
  const [saving, setSaving] = useState<string | null>(null);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [keep, setKeep] = useState<Record<DestinationId, string>>(() => ({
    local: String(config.local.keep),
    drive: String(config.drive.keep),
    supabase: String(config.supabase.keep),
  }));
  const [showAllRuns, setShowAllRuns] = useState(false);

  const statusOf = (id: DestinationId) => overview.destinations.find((d) => d.id === id);
  const isReady = (id: DestinationId) => !!statusOf(id)?.ready;
  const localProblem = statusOf("local")?.ready === false;

  const save = async (what: string, patch: ConfigPatch) => {
    setSaving(what);
    setError(null);
    setSaved(null);
    try {
      onConfig(await backupApi.updateConfig(patch), patch);
      setSaved(what);
    } catch (err) {
      setError(asApiError(err).message);
    } finally {
      setSaving(null);
    }
  };

  const freq: Freq = config.schedule.enabled ? config.schedule.frequency : "off";
  const next = nextScheduledRun(overview);

  const commitKeep = (id: DestinationId) => {
    const n = Number(keep[id]);
    const current = config[id].keep;
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      setError("Keep between 1 and 50 backups.");
      setKeep((k) => ({ ...k, [id]: String(current) }));
      return;
    }
    if (n === current) return;
    const patch = id === "local" ? { local: { keep: n } } : id === "drive" ? { drive: { keep: n } } : { supabase: { keep: n } };
    void save(`keep-${id}`, patch);
  };

  // The same fixes the folder section below offers, so the hint never sends the user
  // elsewhere for something this panel can do.
  const localCtl: LocalControl = {
    changeFolder: () => setChoosingFolder(true),
    useDefault: config.local.dir ? () => void save("folder", { local: { dir: null } }) : undefined,
    recheck: local?.recheck,
    rechecking: local?.rechecking,
    busy: saving !== null || !!local?.busy,
  };

  const defaultDir = dataDir ? joinPath(dataDir, "backups") : null;
  const runs = showAllRuns ? config.history : config.history.slice(0, 5);

  return (
    <Panel
      id="backup-schedule"
      title="Schedule"
      description="Back up automatically and keep only the newest copies."
      className="scroll-mt-[-44px]"
      action={
        <span className="text-xs text-ink" role="status">
          {saving ? <span className="text-ink2">Saving…</span> : saved ? <StatusMark tone="ok">Saved</StatusMark> : null}
        </span>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<Freq>
            label="How often to back up automatically"
            value={freq}
            options={[
              { value: "off", label: "Off" },
              { value: "daily", label: "Daily" },
              { value: "weekly", label: "Weekly" },
            ]}
            disabled={saving !== null}
            onChange={(v) =>
              void save("frequency", v === "off" ? { schedule: { enabled: false } } : { schedule: { enabled: true, frequency: v } })
            }
          />
          {config.schedule.enabled && (
            <span className="text-xs text-ink2">
              Next: <span title={next.title}>{next.text}</span>
            </span>
          )}
        </div>

        {next.failing.length > 0 && (
          <Note tone="warn">
            <p className="font-semibold">
              Scheduled backups to {joinNames(next.failing.map((f) => f.label))} keep failing
            </p>
            <ul className="mt-1 space-y-0.5">
              {next.failing.map((f) => (
                <li key={f.id} className="break-words">
                  <b className="font-semibold">{f.label}:</b> {asSentence(f.error)}{" "}
                  {Number.isFinite(Date.parse(f.since)) ? (
                    <>
                      First failed{" "}
                      <time dateTime={f.since} title={formatDateTime(f.since)}>
                        {formatRelative(f.since)}
                      </time>
                      ; {f.retry}.
                    </>
                  ) : (
                    `${f.retry[0].toUpperCase()}${f.retry.slice(1)}.`
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-1">Only the failing places are retried; the others keep their normal schedule.</p>
          </Note>
        )}

        {config.schedule.enabled && (
          <fieldset className="min-w-0">
            <legend className={`mb-2.5 ${SUBHEAD}`}>Send scheduled backups to</legend>
            <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr))]">
            {DESTINATION_ORDER.map((id) => {
              const on = config.schedule.destinations.includes(id);
              const ready = isReady(id);
              const last = on && config.schedule.destinations.length === 1;
              return (
                <div key={id}>
                  <Checkbox
                    checked={on}
                    disabled={saving !== null || (!ready && !on) || last}
                    onChange={(v) =>
                      void save("destinations", {
                        schedule: {
                          destinations: v
                            ? [...config.schedule.destinations, id]
                            : config.schedule.destinations.filter((x) => x !== id),
                        },
                      })
                    }
                    label={<DestinationName id={id} />}
                    hint={last ? "At least one place is needed." : undefined}
                  />
                  {!ready && (
                    <p className="mt-1 pl-[22px] text-[11px] leading-4 text-ink2">
                      <DestinationHint status={statusOf(id)} drive={drive} local={localCtl} />
                    </p>
                  )}
                </div>
              );
            })}
            </div>
          </fieldset>
        )}

        <fieldset className="min-w-0">
          <legend className={`mb-1 ${SUBHEAD}`}>Keep the newest</legend>
          <p className="mb-2.5 text-[11px] leading-4 text-ink2">
            After each successful backup, the oldest ones beyond this number are removed from that place. Keep between 1 and 50.
          </p>
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr))]">
            {DESTINATION_ORDER.map((id) => (
              <label key={id} className="rn-label">
                <DestinationName id={id} />
                <span className="flex items-center gap-2">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={50}
                    value={keep[id]}
                    disabled={saving !== null}
                    onChange={(e) => setKeep((k) => ({ ...k, [id]: e.target.value }))}
                    onBlur={() => commitKeep(id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitKeep(id);
                    }}
                    className={`${INPUT_CLASS} w-[72px]`}
                  />
                  <span className="text-xs text-ink">{keep[id] === "1" ? "backup" : "backups"}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <h3 className={`mb-1 ${SUBHEAD}`}>Backups folder on this computer</h3>
          <p className="break-all font-mono text-[11px] leading-4 text-ink">
            {config.local.dir ?? defaultDir ?? "“backups” inside your RanknestAI data folder"}
            {!config.local.dir && <span className="ml-1.5 font-body text-ink2">(default)</span>}
          </p>
          {localProblem && (
            <Note tone="warn" className="mt-2">
              RanknestAI can&apos;t save backups in this folder right now, so backups to this computer, scheduled ones
              included, will fail until you choose another folder{config.local.dir ? " or go back to the default" : ""}.
            </Note>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button aria-haspopup="dialog" onClick={() => setChoosingFolder(true)} busy={saving === "folder"}>
              <FolderOpen aria-hidden /> Change…
            </Button>
            {config.local.dir && (
              <Button variant="quiet" onClick={() => void save("folder", { local: { dir: null } })} disabled={saving !== null}>
                Use the default folder
              </Button>
            )}
          </div>
        </div>

        {choosingFolder && (
          <FolderDialog
            current={config.local.dir}
            busy={saving === "folder"}
            onSave={(dir) => void save("folder", { local: { dir } }).finally(() => setChoosingFolder(false))}
            onCancel={() => setChoosingFolder(false)}
          />
        )}
        {error && <Note tone="error">{error}</Note>}

        <Note tone="info">
          Scheduled backups never include your API keys or other settings. Those need a passphrase, so use Back up now
          or Export settings for them. They run while RanknestAI is open; if one was due while the app was closed, it
          runs shortly after you open it.
        </Note>

        <div>
          <h3 className={`mb-1.5 ${SUBHEAD}`}>Recent runs</h3>
          {config.history.length === 0 ? (
            <p className="text-xs text-ink2">No backups have run yet.</p>
          ) : (
            <>
              <div className="-mx-4 overflow-x-auto">
                <table className="rn-tbl min-w-[620px]">
                  <thead>
                    <tr>
                      <th scope="col">Result</th>
                      <th scope="col">When</th>
                      <th scope="col">Started by</th>
                      <th scope="col" className="text-right">
                        Size
                      </th>
                      <th scope="col">Where it went</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((run) => (
                      <tr key={`${run.at}-${run.trigger}`}>
                        <td className="whitespace-nowrap">
                          <StatusMark tone={run.ok ? "ok" : "bad"}>{run.ok ? "Done" : "Failed"}</StatusMark>
                        </td>
                        <td className="whitespace-nowrap">
                          <time dateTime={run.at} title={formatDateTime(run.at)}>
                            {formatRelative(run.at)}
                          </time>
                        </td>
                        <td className="whitespace-nowrap">{triggerLabel(run.trigger)}</td>
                        <td className="whitespace-nowrap text-right">{run.archiveBytes != null ? formatBytes(run.archiveBytes) : "—"}</td>
                        <td className="text-ink2 [overflow-wrap:anywhere]">
                          {run.destinations
                            .map((d) => `${DESTINATION_LABELS[d.id]}: ${d.ok ? "saved" : `failed${d.error ? ` (${d.error})` : ""}`}`)
                            .join(" · ")}
                          {run.error ? ` ${run.error}` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {config.history.length > 5 && (
                <Button variant="quiet" aria-expanded={showAllRuns} onClick={() => setShowAllRuns((v) => !v)} className="-ml-3 mt-1">
                  {showAllRuns ? "Show fewer" : `Show all ${config.history.length}`}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
