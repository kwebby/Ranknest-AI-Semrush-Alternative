/**
 * `<SEOFY_DATA_DIR>/backup-config.json`: where backups go, how many to keep, the schedule (with
 * each destination's last backup and its run of failed scheduled attempts), and the last 20
 * runs. Per machine and never inside a backup — restoring someone else's backup must not start
 * uploading from this computer on their schedule.
 *
 * Every write is read-modify-write under one in-process lock (the scheduler records a run while
 * the Settings page may be saving a change) and lands atomically (temp file + rename), so a
 * crash mid-write leaves the previous file, never half of one. Server-only.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { backupConfigPath, dataDir, isInside, workDir } from "./paths";
import { DEFAULT_BACKUP_CONFIG, FILE_AREAS, type BackupConfig, type BackupRunLog, type DestinationId } from "./types";

const HISTORY_MAX = 20;
const KEEP_MIN = 1;
const KEEP_MAX = 50;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type BackupConfigPatch = DeepPartial<Omit<BackupConfig, "version" | "history">>;

/** A patch that cannot be saved; the route answers 400 with this message. */
export class BackupConfigInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupConfigInvalid";
  }
}

const g = globalThis as typeof globalThis & { __rnBackupConfigLock?: Promise<unknown> };

/** Run `fn` after every earlier config write has finished. */
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const previous = g.__rnBackupConfigLock ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  g.__rnBackupConfigLock = next.catch(() => undefined);
  return next;
}

function clone(cfg: BackupConfig): BackupConfig {
  return JSON.parse(JSON.stringify(cfg)) as BackupConfig;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const DESTS: DestinationId[] = ["local", "drive", "supabase"];
const MACHINE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

type ScheduleFailures = NonNullable<BackupConfig["schedule"]["failures"]>;

/**
 * `failures` once `entry` is in the run log. Only scheduled runs count: a destination the run did
 * not reach adds a failure (the newest error; `since` stays at the first), one it reached ends
 * its run of failures. An attempt no newer than the last backup that reached it no longer counts.
 */
function noteRun(failures: ScheduleFailures, entry: BackupRunLog, lastRunBy: BackupConfig["schedule"]["lastRunBy"]): ScheduleFailures {
  if (entry?.trigger !== "scheduled" || !Array.isArray(entry.destinations) || !isTime(entry.at)) return failures;
  const out = { ...failures };
  for (const d of entry.destinations) {
    if (!d || !DESTS.includes(d.id)) continue;
    const reached = lastRunBy?.[d.id];
    if (isTime(reached) && Date.parse(entry.at) <= Date.parse(reached)) continue;
    if (d.ok) {
      delete out[d.id];
      continue;
    }
    const prev = out[d.id];
    const error = (typeof d.error === "string" && d.error) || (typeof entry.error === "string" && entry.error) || undefined;
    out[d.id] = { count: (prev?.count ?? 0) + 1, lastAt: entry.at, since: prev?.since ?? entry.at, ...(error ? { error } : {}) };
  }
  return out;
}

/**
 * schedule.failures rebuilt from the run log, oldest run first: for a file written before the
 * failures were kept (and a config built by hand). Only what is still in the 20 entries counts.
 */
export function failuresFromLog(cfg: BackupConfig): ScheduleFailures {
  return [...cfg.history].reverse().reduce((f, e) => noteRun(f, e, cfg.schedule.lastRunBy), {} as ScheduleFailures);
}

/**
 * When the schedule was last satisfied everywhere: the oldest of the scheduled destinations'
 * last runs, or null while one of them has never had a backup. Derived, never stored on its
 * own, so adding a destination to the schedule makes a backup due for it.
 */
function scheduleSatisfiedAt(s: BackupConfig["schedule"]): string | null {
  let oldest: string | null = null;
  for (const d of s.destinations) {
    const at = s.lastRunBy?.[d];
    if (!isTime(at)) return null;
    if (!oldest || Date.parse(at) < Date.parse(oldest)) oldest = at;
  }
  return oldest;
}

function keepOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= KEEP_MIN && v <= KEEP_MAX ? v : fallback;
}

/** Whatever is on disk, repaired field by field onto the defaults (a hand-edited file never breaks the page). */
function normalise(raw: unknown): BackupConfig {
  const cfg = clone(DEFAULT_BACKUP_CONFIG);
  if (!isObj(raw)) return cfg;
  if (typeof raw.machineId === "string" && MACHINE_ID_RE.test(raw.machineId)) cfg.machineId = raw.machineId;
  if (isObj(raw.local)) {
    const dir = raw.local.dir;
    cfg.local.dir = typeof dir === "string" && path.isAbsolute(dir) ? dir : null;
    cfg.local.keep = keepOr(raw.local.keep, cfg.local.keep);
  }
  if (isObj(raw.drive)) {
    cfg.drive.folderId = typeof raw.drive.folderId === "string" && raw.drive.folderId ? raw.drive.folderId : null;
    cfg.drive.keep = keepOr(raw.drive.keep, cfg.drive.keep);
  }
  if (isObj(raw.supabase)) cfg.supabase.keep = keepOr(raw.supabase.keep, cfg.supabase.keep);
  if (isObj(raw.schedule)) {
    const s = raw.schedule;
    cfg.schedule.enabled = s.enabled === true;
    cfg.schedule.frequency = s.frequency === "daily" ? "daily" : "weekly";
    if (Array.isArray(s.destinations)) {
      const d = [...new Set(s.destinations.filter((x): x is DestinationId => DESTS.includes(x as DestinationId)))];
      cfg.schedule.destinations = d.length ? d : ["local"];
    }
    const by: Partial<Record<DestinationId, string>> = {};
    if (isObj(s.lastRunBy)) {
      for (const d of DESTS) if (isTime(s.lastRunBy[d])) by[d] = s.lastRunBy[d] as string;
    } else if (isTime(s.lastRunAt)) {
      // Written before per-destination times: the one time stood for every scheduled destination.
      for (const d of cfg.schedule.destinations) by[d] = s.lastRunAt;
    }
    cfg.schedule.lastRunBy = by;
  }
  cfg.schedule.lastRunAt = scheduleSatisfiedAt(cfg.schedule);
  if (Array.isArray(raw.history)) cfg.history = (raw.history.filter(isObj) as unknown as BackupRunLog[]).slice(0, HISTORY_MAX);
  const kept = isObj(raw.schedule) ? raw.schedule.failures : undefined;
  if (isObj(kept)) {
    const failures: ScheduleFailures = {};
    for (const d of DESTS) {
      const f = kept[d];
      if (!isObj(f) || typeof f.count !== "number" || !Number.isInteger(f.count) || f.count < 1 || !isTime(f.lastAt) || !isTime(f.since)) continue;
      failures[d] = { count: f.count, lastAt: f.lastAt, since: f.since, ...(typeof f.error === "string" && f.error ? { error: f.error } : {}) };
    }
    cfg.schedule.failures = failures;
  } else {
    // Written before the failures were kept: start from what the run log still holds.
    cfg.schedule.failures = failuresFromLog(cfg);
  }
  return cfg;
}

async function readRaw(): Promise<BackupConfig> {
  try {
    return normalise(JSON.parse(await fsp.readFile(backupConfigPath(), "utf8")));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[backup] backup-config.json unreadable, using defaults");
    return clone(DEFAULT_BACKUP_CONFIG);
  }
}

async function writeRaw(cfg: BackupConfig): Promise<void> {
  const file = backupConfigPath();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, file);
}

export async function readBackupConfig(): Promise<BackupConfig> {
  await (g.__rnBackupConfigLock ?? Promise.resolve());
  return readRaw();
}

/** Read, change and save under the lock. */
export function mutateBackupConfig(fn: (cfg: BackupConfig) => void): Promise<BackupConfig> {
  return locked(async () => {
    const cfg = await readRaw();
    fn(cfg);
    cfg.schedule.lastRunAt = scheduleSatisfiedAt(cfg.schedule);
    await writeRaw(cfg);
    return cfg;
  });
}

/**
 * This computer's id, made once and kept in backup-config.json. It tags every backup made
 * here, so retention at a destination another computer shares (the same Drive folder or
 * Supabase user, a synced local folder) only ever prunes this computer's own backups.
 */
export async function machineId(): Promise<string> {
  const current = (await readBackupConfig()).machineId;
  if (current) return current;
  const cfg = await mutateBackupConfig((c) => {
    if (!c.machineId) c.machineId = randomUUID();
  });
  return cfg.machineId!;
}

function validKeep(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < KEEP_MIN || v > KEEP_MAX) {
    throw new BackupConfigInvalid(`${label} must be a whole number from ${KEEP_MIN} to ${KEEP_MAX}.`);
  }
  return v;
}

/** A folder the user picked for local backups: absolute, creatable, writable, not ours. */
function validLocalDir(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" || !v.trim()) throw new BackupConfigInvalid("Choose a folder for backups on this computer.");
  if (!path.isAbsolute(v.trim())) throw new BackupConfigInvalid("The backup folder must be a full path.");
  const dir = path.resolve(v.trim());
  // Folders a restore replaces wholesale (or that the app prunes) would lose the backups in them.
  const owned = [workDir(), path.join(dataDir(), "pgdata"), ...FILE_AREAS.map((a) => path.join(dataDir(), ...a.rel.split("/")))];
  if (owned.some((d) => isInside(d, dir))) {
    throw new BackupConfigInvalid("That folder is used by RanknestAI itself. Choose another one.");
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    if (!fs.statSync(dir).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new BackupConfigInvalid("RanknestAI cannot write to that folder. Choose another one.");
  }
  return dir;
}

/**
 * Apply a partial update from the Settings page. Unknown keys are ignored; invalid values
 * throw BackupConfigInvalid. `machineId`, `schedule.lastRunAt` / `lastRunBy` / `failures` and
 * `history` are server-owned and never taken from a patch.
 */
export async function updateBackupConfig(patch: unknown): Promise<BackupConfig> {
  if (!isObj(patch)) throw new BackupConfigInvalid("Send the settings to change as a JSON object.");
  const p = patch as Record<string, unknown>;
  // Validate everything before taking the lock, so a bad value changes nothing.
  const next: ((cfg: BackupConfig) => void)[] = [];
  if (p.local !== undefined) {
    if (!isObj(p.local)) throw new BackupConfigInvalid("Invalid local backup settings.");
    if ("dir" in p.local) {
      const dir = validLocalDir(p.local.dir);
      next.push((c) => (c.local.dir = dir));
    }
    if (p.local.keep !== undefined) {
      const keep = validKeep(p.local.keep, "Backups to keep on this computer");
      next.push((c) => (c.local.keep = keep));
    }
  }
  if (p.drive !== undefined) {
    if (!isObj(p.drive)) throw new BackupConfigInvalid("Invalid Google Drive settings.");
    if ("folderId" in p.drive) {
      const id = p.drive.folderId;
      if (id !== null && (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(id))) {
        throw new BackupConfigInvalid("Invalid Google Drive folder.");
      }
      next.push((c) => (c.drive.folderId = id as string | null));
    }
    if (p.drive.keep !== undefined) {
      const keep = validKeep(p.drive.keep, "Backups to keep in Google Drive");
      next.push((c) => (c.drive.keep = keep));
    }
  }
  if (p.supabase !== undefined) {
    if (!isObj(p.supabase)) throw new BackupConfigInvalid("Invalid Supabase settings.");
    if (p.supabase.keep !== undefined) {
      const keep = validKeep(p.supabase.keep, "Backups to keep in Supabase");
      next.push((c) => (c.supabase.keep = keep));
    }
  }
  if (p.schedule !== undefined) {
    const s = p.schedule;
    if (!isObj(s)) throw new BackupConfigInvalid("Invalid schedule.");
    if (s.enabled !== undefined) {
      if (typeof s.enabled !== "boolean") throw new BackupConfigInvalid("Invalid schedule.");
      const enabled = s.enabled;
      next.push((c) => (c.schedule.enabled = enabled));
    }
    if (s.frequency !== undefined) {
      if (s.frequency !== "daily" && s.frequency !== "weekly") throw new BackupConfigInvalid("Choose daily or weekly.");
      const frequency = s.frequency;
      next.push((c) => (c.schedule.frequency = frequency));
    }
    if (s.destinations !== undefined) {
      const d = s.destinations;
      if (!Array.isArray(d) || !d.every((x) => DESTS.includes(x as DestinationId))) {
        throw new BackupConfigInvalid("Invalid backup destinations.");
      }
      const unique = [...new Set(d as DestinationId[])];
      if (!unique.length) throw new BackupConfigInvalid("Choose at least one place for scheduled backups.");
      next.push((c) => (c.schedule.destinations = unique));
    }
  }
  return mutateBackupConfig((cfg) => {
    for (const apply of next) apply(cfg);
  });
}

/**
 * Record a run, newest first, keeping the last 20. A scheduled run also updates each of its
 * destinations' failures (see noteRun), which outlive the entry in the log.
 */
export async function appendRunLog(entry: BackupRunLog): Promise<void> {
  await mutateBackupConfig((cfg) => {
    cfg.history = [entry, ...cfg.history].slice(0, HISTORY_MAX);
    cfg.schedule.failures = noteRun(cfg.schedule.failures ?? {}, entry, cfg.schedule.lastRunBy);
  });
}

/**
 * `destinations` (default: every scheduled one) received a backup made at `at` — a scheduled
 * run or a manual one. Only destinations the backup actually reached count, so one that failed
 * stays due and is retried instead of waiting a whole period. A time never moves backwards. It
 * ends each reached destination's failures that are no newer than the backup.
 */
export async function setScheduleLastRun(at: string, destinations?: DestinationId[]): Promise<void> {
  await mutateBackupConfig((cfg) => {
    const by = { ...(cfg.schedule.lastRunBy ?? {}) };
    const failures = { ...(cfg.schedule.failures ?? {}) };
    for (const d of destinations ?? cfg.schedule.destinations) {
      const prev = by[d];
      if (!isTime(prev) || Date.parse(prev) < Date.parse(at)) by[d] = at;
      const failed = failures[d];
      if (failed && !(Date.parse(failed.lastAt) > Date.parse(at))) delete failures[d];
    }
    cfg.schedule.lastRunBy = by;
    cfg.schedule.failures = failures;
  });
}
