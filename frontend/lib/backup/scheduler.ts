/**
 * Scheduled backups (daily or weekly), run by the Next server while RanknestAI is open.
 *
 * Like the llms.txt schedule (lib/llms/scheduler.ts) this runs only while the app is open, so there is no
 * always-on cron: the first check runs a minute after the server starts (so it never competes
 * with the first paint), then hourly. Each scheduled destination keeps its own last run
 * (BackupConfig.schedule.lastRunBy, set by a scheduled or manual backup that reached it), and a
 * backup is due when any of them is older than 24 h / 7 d — so a week the app was closed is
 * caught up on the next launch (once, not once per missed day).
 *
 * Two kinds of run, kept apart on purpose:
 *   - A REGULAR run: a destination is due for its normal period. It also takes every healthy
 *     destination past half its period, so destinations that drifted apart line up again.
 *   - A RETRY: every destination that is due has failed its scheduled attempts since the last
 *     backup that reached it. The run goes to those alone. Pulling healthy destinations along
 *     on a retry would give them a backup every half period, and keep-N would then cover half
 *     the time the user chose.
 *   A failing destination waits 6 h after its first failure in a row, then 12 h, 24 h and so on,
 *   but never longer than the period: a user whose Google sign-in expired is not charged a
 *   full export four times a day, and the destination is still tried at least once a period.
 *   Its run of failures is kept in backup-config.json (schedule.failures, updated as each
 *   scheduled run is logged), not read back from the 20-entry run log, which manual and
 *   "Back up first" runs share and could push the failures out of.
 *
 * Before a run starts, each chosen destination is asked for its status(). One that is not ready
 * (Google disconnected, Supabase signed out or paused, a backups folder that cannot be written)
 * is logged as a failed attempt without exporting anything; if none is ready, no backup is
 * built at all. Only destinations that answered ready get the export.
 *
 * Armed by GET /api/backup and by the app shell's BackupNotices on load. Skips a check while
 * another backup, restore or cleanup runs. Scheduled backups never include settings.
 * Server-only.
 */

import { appendRunLog, failuresFromLog, readBackupConfig } from "./config";
import { startBackupJob, type UnavailableDestination } from "./create";
import { getDestination } from "./destinations";
import { activeJob, BackupError } from "./jobs";
import {
  DESTINATION_LABELS,
  type BackupConfig,
  type BackupErrorCode,
  type BackupOverview,
  type DestinationId,
  type DestinationStatus,
} from "./types";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The wait after the first failure in a row; it doubles with every further one. */
const FIRST_RETRY_MS = 6 * HOUR_MS;
/** A destination that does not answer its status in time counts as not ready this once. */
const STATUS_TIMEOUT_MS = 10_000;

const g = globalThis as typeof globalThis & {
  __rnBackupSchedulerStarted?: boolean;
  __rnBackupSchedulerChecking?: boolean;
};

export type ScheduleCheck = "disabled" | "not_due" | "busy" | "backing_off" | "unavailable" | "started";

/** One scheduled destination as the scheduler sees it at `now`. */
export interface DestinationPlan {
  id: DestinationId;
  /** ms since the last backup that reached it; Infinity when none has. */
  age: number;
  /** Past its period. */
  overdue: boolean;
  /** Scheduled attempts that failed in a row since the last backup that reached it. */
  failures: number;
  /** When it is next tried (ms): its period, or its retry time while it is failing. */
  dueAt: number;
  /** The newest failure's message, and when the failures began (ISO). */
  error?: string;
  since?: string;
}

function periodMs(cfg: BackupConfig): number {
  return cfg.schedule.frequency === "daily" ? DAY_MS : 7 * DAY_MS;
}

/** 6 h after the 1st failure in a row, 12 h after the 2nd, 24 h after the 3rd…, at most `every`. */
export function retryDelayMs(failures: number, every: number): number {
  const doublings = Math.min(20, Math.max(0, failures - 1));
  return Math.min(every, FIRST_RETRY_MS * 2 ** doublings);
}

/**
 * The failed scheduled attempts at `dest` since a backup last reached it (schedule.failures). A
 * manual backup that reached it ends the run of failures, because it moved lastRunBy.
 */
function failureStreak(
  cfg: BackupConfig,
  failures: NonNullable<BackupConfig["schedule"]["failures"]>,
  dest: DestinationId,
): { count: number; lastAt: number; error?: string; since?: string } {
  const reached = Date.parse(cfg.schedule.lastRunBy?.[dest] ?? "");
  const f = failures[dest];
  const lastAt = Date.parse(f?.lastAt ?? "");
  if (!f || !(f.count > 0) || !Number.isFinite(lastAt) || (Number.isFinite(reached) && lastAt <= reached)) return { count: 0, lastAt: NaN };
  return { count: f.count, lastAt, error: f.error, since: f.since };
}

/** Every scheduled destination's state at `now`. */
export function schedulePlan(cfg: BackupConfig, now = Date.now()): DestinationPlan[] {
  const every = periodMs(cfg);
  const failures = cfg.schedule.failures ?? failuresFromLog(cfg);
  return cfg.schedule.destinations.map((id) => {
    const last = Date.parse(cfg.schedule.lastRunBy?.[id] ?? "");
    const age = Number.isFinite(last) ? now - last : Infinity;
    // Never reached: due right away.
    const regularAt = Number.isFinite(last) ? last + every : now;
    const streak = failureStreak(cfg, failures, id);
    const dueAt = streak.count ? Math.max(regularAt, streak.lastAt + retryDelayMs(streak.count, every)) : regularAt;
    return {
      id,
      age,
      overdue: age >= every,
      failures: streak.count,
      dueAt,
      ...(streak.count
        ? { error: streak.error ?? `The backup could not be saved to ${DESTINATION_LABELS[id]}.`, since: streak.since }
        : {}),
    };
  });
}

/** BackupOverview.schedule: what the Backup page shows instead of guessing from lastRunAt. */
export function scheduleOverview(cfg: BackupConfig, now = Date.now()): BackupOverview["schedule"] {
  if (!cfg.schedule.enabled) return undefined;
  const plan = schedulePlan(cfg, now);
  const next = plan.length ? Math.min(...plan.map((p) => p.dueAt)) : NaN;
  const failing = plan.filter((p) => p.failures > 0);
  return {
    nextRunAt: Number.isFinite(next) ? new Date(Math.max(now, next)).toISOString() : null,
    // Within a minute of each other counts as the same check.
    retrying: failing.filter((p) => p.dueAt <= next + MINUTE_MS).map((p) => p.id),
    failing: failing.map((p) => ({ id: p.id, error: p.error ?? "", since: p.since ?? "" })),
  };
}

/**
 * The destinations a check at `now` sends a backup to, or why none: see the header for the
 * regular / retry rule.
 */
export function pickScheduledDestinations(
  cfg: BackupConfig,
  now = Date.now(),
): { check: "disabled" | "not_due" | "backing_off"; destinations?: undefined } | { check: "due"; destinations: DestinationId[]; retry: boolean } {
  const s = cfg.schedule;
  if (!s.enabled || !s.destinations.length) return { check: "disabled" };
  const plan = schedulePlan(cfg, now);
  if (!plan.some((p) => p.overdue)) return { check: "not_due" };
  const runnable = plan.filter((p) => now >= p.dueAt);
  if (!runnable.length) return { check: "backing_off" };
  const every = periodMs(cfg);
  const regular = runnable.some((p) => p.failures === 0);
  const picked = regular ? plan.filter((p) => now >= p.dueAt || (p.failures === 0 && p.age >= every / 2)) : runnable;
  return { check: "due", destinations: picked.map((p) => p.id), retry: !regular };
}

const STATE_CODES: Record<string, BackupErrorCode> = {
  not_connected: "drive_not_connected",
  needs_scope: "drive_needs_scope",
  api_disabled: "drive_api_disabled",
  quota: "drive_quota",
  not_configured: "supabase_not_configured",
  signed_out: "supabase_signed_out",
  needs_setup: "supabase_needs_setup",
  paused: "supabase_paused",
  unreachable: "supabase_unreachable",
  restricted: "supabase_restricted",
  unwritable: "forbidden",
  read_only: "forbidden",
};

async function statusWithTimeout(id: DestinationId): Promise<DestinationStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getDestination(id).status(),
      new Promise<DestinationStatus>((resolve) => {
        timer = setTimeout(
          () => resolve({ id, ready: false, state: "error", message: `${DESTINATION_LABELS[id]} did not answer in time.` }),
          STATUS_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    return { id, ready: false, state: "error", message: (err as Error).message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function unavailable(status: DestinationStatus): UnavailableDestination {
  const label = DESTINATION_LABELS[status.id];
  return {
    destination: status.id,
    error: `Not tried: ${status.message?.trim() || `${label} is not ready (${status.state}).`}`,
    ...(STATE_CODES[status.state] ? { errorCode: STATE_CODES[status.state] } : {}),
  };
}

/** Start a scheduled backup when one is due. Safe to call at any time; overlapping calls are ignored. */
export async function runDueBackup(now = Date.now()): Promise<ScheduleCheck> {
  if (g.__rnBackupSchedulerChecking) return "busy";
  g.__rnBackupSchedulerChecking = true;
  try {
    const cfg = await readBackupConfig();
    const pick = pickScheduledDestinations(cfg, now);
    if (pick.check !== "due") return pick.check;

    if (activeJob()) {
      console.log("[backup] scheduled backup is due; waiting for the running job to finish");
      return "busy";
    }
    // Ask first: a destination that cannot take a backup must not cost a full export.
    const statuses = await Promise.all(pick.destinations.map(statusWithTimeout));
    const ready = statuses.filter((st) => st.ready).map((st) => st.id);
    const skipped = statuses.filter((st) => !st.ready).map(unavailable);
    if (!ready.length) {
      await appendRunLog({
        at: new Date(now).toISOString(),
        trigger: "scheduled",
        ok: false,
        destinations: skipped.map((u) => ({ id: u.destination, ok: false, error: u.error })),
        error: "Nothing was backed up: no scheduled destination is ready.",
      });
      console.log(`[backup] scheduled ${pick.retry ? "retry" : "backup"} skipped: ${skipped.map((u) => u.destination).join(", ")} not ready`);
      return "unavailable";
    }

    try {
      const job = startBackupJob({ destinations: ready, trigger: "scheduled" }, { unavailable: skipped });
      console.log(
        `[backup] scheduled ${cfg.schedule.frequency} ${pick.retry ? "retry" : "backup"} started to ${ready.join(", ")}` +
          `${skipped.length ? ` (not ready: ${skipped.map((u) => u.destination).join(", ")})` : ""} (job ${job.id})`,
      );
      return "started";
    } catch (err) {
      if (err instanceof BackupError && err.code === "busy") return "busy";
      throw err;
    }
  } catch (err) {
    console.error("[backup] scheduled backup check failed:", (err as Error).message);
    return "busy";
  } finally {
    g.__rnBackupSchedulerChecking = false;
  }
}

/** Arm the scheduler once per server process. */
export function ensureBackupScheduler(): void {
  if (g.__rnBackupSchedulerStarted) return;
  g.__rnBackupSchedulerStarted = true;
  const first = setTimeout(() => void runDueBackup(), MINUTE_MS);
  first.unref?.();
  const timer = setInterval(() => void runDueBackup(), HOUR_MS);
  // Never hold the process open for this.
  timer.unref?.();
  console.log("[backup] scheduler armed: first check in 60 s, then hourly");
}
