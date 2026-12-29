/**
 * Cleanup targets that are files and folders rather than rows: stored files nothing refers to,
 * old database safety copies, old local backups and leftover temporary work.
 *
 * Every path is resolved and checked to sit inside the data folder before it is removed
 * (fsutil removeInsideData), and stored files go through their own store's delete helper.
 *
 * Server-only.
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { activeJob } from "@/lib/backup/jobs";
// openRestoreRefs is also re-exported by lib/backup/restore; the files module is the light import
// (no restore → create → export chain pulled into /api/storage).
import { isWorkPathHeld, openRestoreRefs } from "@/lib/backup/files";
import { BACKUP_EXT, type BackupRecord } from "@/lib/backup/types";
import { backupConfigPath, dataDir, defaultLocalBackupsDir, isInside, workDir } from "@/lib/backup/paths";
import { isReferenced, listStoreFiles, removeStoredFile, tidyStores } from "./files";
import { removeInsideData, treeSize } from "./fsutil";
import { referencedFiles } from "./refs";
import { breathe, needDb, lastRemoved } from "./db-targets";
import type { Match, Removed, SelectEnv, Selection, StepControl } from "./types";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A file this young may belong to something still being edited or uploaded (not saved yet). */
export const ORPHAN_GRACE_MS = DAY;
/** Temporary work this young may belong to an upload, inspect or export still in progress. */
const TEMP_GRACE_MS = HOUR;

/**
 * The only folders "Safety copies" ever offers: what a restore moves the replaced
 * data into (`before-restore-20260924-213000`). The app made them, and their restore journal
 * says whether they are only a copy (holdsUnrestoredData).
 */
export const RESTORE_SAFETY_COPY_RE = /^before-restore-\d{8}-\d{6}(-\d+)?$/;

export function isSafetyCopyName(name: string): boolean {
  return RESTORE_SAFETY_COPY_RE.test(name);
}

/**
 * Database folders a user set aside by hand: `pgdata.corrupt-backup` (what older
 * versions advised when the database would not open), any other `pgdata.*` /
 * `pgdata-*`, and `RanknestAI-database-set-aside-<date>` (what it advises now — a name no cleanup
 * pattern matches). Nothing in the app creates these, so there is no telling what is in one: it
 * may be the user's only copy of their data, one support could still recover. They are never
 * offered for deletion and never counted as reclaimable; the storage summary shows them as
 * "Database set aside by hand".
 */
export const SET_ASIDE_DATABASE_RES = [/^pgdata[.-].+$/, /^RanknestAI-database-set-aside(-.+)?$/];

export function isSetAsideDatabaseName(name: string): boolean {
  return name !== "pgdata" && SET_ASIDE_DATABASE_RES.some((re) => re.test(name));
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const byDateDesc = (a: Match, b: Match): number => (b.date ?? "").localeCompare(a.date ?? "");

function done(target: Selection["target"], matches: Match[], notes: string[], apply: Selection["apply"]): Selection {
  matches.sort(byDateDesc);
  return { target, matches, bytes: matches.reduce((s, m) => s + m.bytes, 0), notes, apply };
}

/** Delete one item at a time with Cancel honoured between items; a canceled run still reports what went. */
async function applyEach(matches: Match[], step: StepControl, remove: (m: Match) => Promise<boolean>): Promise<Removed> {
  const removed: Removed = { count: 0, bytes: 0 };
  lastRemoved.set(step, removed);
  let n = 0;
  for (const m of matches) {
    step.check();
    if (await remove(m)) {
      removed.count++;
      removed.bytes += m.bytes;
    }
    step.progress(++n, matches.length);
    await breathe();
  }
  return removed;
}

/** "20260924" / "20260924-213000" in a folder name → that local time; null when absent. */
function dateInName(name: string): Date | null {
  const m = /(\d{4})(\d{2})(\d{2})(?:-(\d{2})(\d{2})(\d{2}))?/.exec(name);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return Number.isFinite(d.getTime()) && d.getFullYear() >= 2020 ? d : null;
}

/* ───────────────────────────── unused files ───────────────────────────── */

async function selectOrphans(env: SelectEnv): Promise<Selection> {
  // Without the database there is no way to know what is referenced: never guess.
  const db = needDb(env.db);
  const refs = await referencedFiles(db);
  const files = await listStoreFiles();
  const graceCut = env.now - ORPHAN_GRACE_MS;
  const cut = Math.min(graceCut, env.before ? env.before.getTime() : Infinity);
  const matches: Match[] = [];
  let fresh = 0;
  const byId = new Map<string, (typeof files)[number]>();
  for (const f of files) {
    if (isReferenced(f, refs)) continue;
    if (f.mtimeMs >= graceCut) {
      fresh++;
      continue;
    }
    if (f.mtimeMs >= cut) continue;
    const id = `${f.store.id}:${f.name}`;
    byId.set(id, f);
    matches.push({ id, label: `${f.store.label} · ${f.name}`, date: new Date(f.mtimeMs).toISOString(), bytes: f.size });
  }
  const notes: string[] = [];
  if (fresh) notes.push(`${plural(fresh, "unused file")} from the last 24 hours ${fresh === 1 ? "is" : "are"} kept in case ${fresh === 1 ? "it is" : "they are"} still being edited.`);
  return done("orphan_files", matches, notes, async (step) => {
    // Look again right before deleting: a carousel saved since the preview may use a file now.
    const now = await referencedFiles(db);
    const result = await applyEach(matches, step, async (m) => {
      const f = byId.get(m.id);
      if (!f || isReferenced(f, now)) return false;
      return removeStoredFile(f);
    });
    await tidyStores().catch(() => undefined);
    return result;
  });
}

/* ───────────────────────────── safety copies ───────────────────────────── */

/** The journal a restore keeps inside each before-restore-* folder. */
const RESTORE_JOURNAL = "restore-journal.json";
/** Journal states after which the folder only holds the replaced data: the swap finished or was fully undone. */
const SETTLED_JOURNAL_STATES = new Set(["done", "rolled-back"]);

/**
 * Whether a safety copy is only a copy: its restore journal says the swap finished ("done") or
 * was fully undone ("rolled-back"). A folder whose restore is still running, rolling back, or
 * could not be rolled back ("rollback-failed") holds data that never went back into place —
 * possibly the only copy of it — and the launcher reads its journal to finish a rollback on the next
 * start. The journal is written before anything is moved, so a folder without one
 * was not made by a restore (copied or renamed by hand): it is not provably a copy either.
 * None of those are offered for deletion.
 */
async function holdsUnrestoredData(abs: string): Promise<boolean> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(abs, RESTORE_JOURNAL), "utf8");
  } catch {
    return true;
  }
  try {
    const journal = JSON.parse(text) as { state?: unknown };
    return !(typeof journal.state === "string" && SETTLED_JOURNAL_STATES.has(journal.state));
  } catch {
    // Unreadable: can't tell, so keep it.
    return true;
  }
}

const listNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

async function selectSafetyCopies(env: SelectEnv): Promise<Selection> {
  const root = dataDir();
  let names: string[] = [];
  try {
    names = await fsp.readdir(root);
  } catch {
    names = [];
  }
  const matches: Match[] = [];
  const unsettled: string[] = [];
  const setAside: string[] = [];
  for (const name of names) {
    const restoreCopy = isSafetyCopyName(name);
    if (!restoreCopy && !isSetAsideDatabaseName(name)) continue;
    const abs = path.join(root, name);
    const st = await fsp.lstat(abs).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
    // Named or not, a folder set aside by hand is only ever mentioned, never matched.
    if (!restoreCopy) {
      setAside.push(name);
      continue;
    }
    if (env.ids && !env.ids.has(name)) continue;
    if (await holdsUnrestoredData(abs)) {
      unsettled.push(name);
      continue;
    }
    const date = dateInName(name) ?? st.mtime;
    if (env.before && date.getTime() >= env.before.getTime()) continue;
    const size = await treeSize(abs);
    matches.push({ id: name, label: name, date: date.toISOString(), bytes: size.bytes });
  }
  const notes: string[] = [];
  if (unsettled.length) {
    notes.push(
      `${listNames(unsettled)} ${unsettled.length === 1 ? "holds" : "hold"} data a restore could not put back (or ${unsettled.length === 1 ? "has" : "have"} no record of a finished restore), so ${unsettled.length === 1 ? "it isn't" : "they aren't"} offered here. Copy what you need out of ${unsettled.length === 1 ? "it" : "them"} in your data folder first; then ${unsettled.length === 1 ? "it" : "they"} can be deleted by hand.`,
    );
  }
  if (setAside.length) {
    notes.push(
      `${listNames(setAside)} ${setAside.length === 1 ? "is a database" : "are databases"} set aside by hand, which may hold the only copy of older data, so ${setAside.length === 1 ? "it is" : "they are"} never deleted from here. Once you're sure you don't need ${setAside.length === 1 ? "it" : "them"}, delete ${setAside.length === 1 ? "it" : "them"} yourself from your data folder.`,
    );
  }
  return done("safety_copies", matches, notes, (step) =>
    applyEach(matches, step, async (m) => {
      const abs = path.join(root, m.id);
      // A restore that started since the preview (and failed) would have written its journal here.
      if (await holdsUnrestoredData(abs)) return false;
      return removeInsideData(abs);
    }),
  );
}

/* ───────────────────────────── old local backups ───────────────────────────── */

/** The local backups folder the user chose, or the default one. */
export async function localBackupsDir(): Promise<string> {
  try {
    const { readBackupConfig } = await import("@/lib/backup/config");
    const config = await readBackupConfig();
    return config.local.dir || defaultLocalBackupsDir();
  } catch {
    try {
      const raw = JSON.parse(await fsp.readFile(backupConfigPath(), "utf8")) as { local?: { dir?: unknown } };
      return typeof raw.local?.dir === "string" && raw.local.dir ? raw.local.dir : defaultLocalBackupsDir();
    } catch {
      return defaultLocalBackupsDir();
    }
  }
}

interface LocalBackups {
  records: BackupRecord[];
  remove(record: BackupRecord): Promise<boolean>;
}

/**
 * Local backups through the local destination (it owns that folder, including one the user
 * picked outside the data folder). If that module cannot load, fall back to listing the folder
 * directly — and then only delete inside the data folder.
 */
async function localBackups(): Promise<LocalBackups> {
  try {
    const { localDestination } = await import("@/lib/backup/destinations/local");
    const records = await localDestination.list();
    return {
      records,
      async remove(record) {
        await localDestination.remove(record.ref);
        if (!record.path) return true;
        // Count it only once the file is really gone.
        return !(await fsp.lstat(record.path).catch(() => null));
      },
    };
  } catch {
    const dir = await localBackupsDir();
    const records: BackupRecord[] = [];
    for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(BACKUP_EXT)) continue;
      const st = await fsp.lstat(path.join(dir, name)).catch(() => null);
      if (!st?.isFile()) continue;
      records.push({
        destination: "local",
        ref: name,
        name,
        createdAt: st.mtime.toISOString(),
        sizeBytes: st.size,
        path: path.join(dir, name),
      });
    }
    return {
      records,
      async remove(record) {
        const abs = record.path ?? path.join(dir, record.ref);
        return isInside(dataDir(), abs) ? removeInsideData(abs) : false;
      },
    };
  }
}

/** Local backup refs a restore currently has open (inspected, waiting for the passphrase or the stage). */
function localRestoreRefs(): Set<string> {
  return new Set(openRestoreRefs().filter((r) => r.destination === "local").map((r) => r.ref));
}

/**
 * This computer's backup id — the value lib/backup/config machineId() returns — or null when it
 * can't be read, and then nothing counts as ours. Read rather than minted: machineId() writes a
 * new id into backup-config.json when there is none, which a preview has no business doing, and a
 * freshly minted id matches no existing backup anyway.
 */
async function thisMachineId(): Promise<string | null> {
  try {
    const { readBackupConfig } = await import("@/lib/backup/config");
    return (await readBackupConfig()).machineId ?? null;
  } catch {
    return null;
  }
}

/**
 * Old backups this computer made. The backups folder can be shared (a synced Dropbox, OneDrive
 * or NAS folder that another computer backs up into too), and file names carry only a date, so
 * a backup is ours only when its manifest's machineId is this computer's — the same rule
 * retention follows. Another computer's backups, and ones that don't say who made them, are
 * counted in a note and never matched, unless a filter names them by id: that is the user
 * picking one on purpose, and its label says whose it is.
 */
async function selectOldBackups(env: SelectEnv): Promise<Selection> {
  const local = await localBackups();
  const me = await thisMachineId();
  const ours = (r: BackupRecord): boolean => !!me && r.machineId === me;
  // Newest first; names carry the time too (backupFileName), so they break a tie.
  const sorted = [...local.records].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  // "Newest" means the newest this computer already had. The backup this run just made ("Back up
  // first") is kept on its own; counting it as the newest would demote the backup the preview
  // promised to keep and delete it. Another computer's newest doesn't count either: keeping it
  // while deleting all of ours would leave this computer with none.
  const existing = sorted.filter((r) => !env.protectBackupRefs.has(r.ref));
  const newestOurs = existing.find(ours);
  const inRestore = localRestoreRefs();
  const matches: Match[] = [];
  const recordOf = new Map<string, BackupRecord>();
  const notes: string[] = [];
  let restoring = 0;
  let foreign = 0;
  for (const r of existing) {
    // The newest backup is never offered: cleaning up must not leave the user with none.
    if (r === newestOurs) continue;
    const mine = ours(r);
    if (!mine && !env.ids?.has(r.ref)) {
      foreign++;
      continue;
    }
    if (env.ids && !env.ids.has(r.ref)) continue;
    if (inRestore.has(r.ref)) {
      restoring++;
      continue;
    }
    if (env.before && Date.parse(r.createdAt) >= env.before.getTime()) continue;
    recordOf.set(r.ref, r);
    matches.push({ id: r.ref, label: mine ? r.name : `${r.name} · made on another computer`, date: r.createdAt, bytes: r.sizeBytes });
  }
  if (newestOurs) notes.push("The newest backup this computer made is always kept.");
  if (foreign) {
    notes.push(
      `${plural(foreign, "backup")} in this folder ${foreign === 1 ? "was" : "were"} made on another computer, or ${foreign === 1 ? "doesn't" : "don't"} say which computer made ${foreign === 1 ? "it" : "them"}, so ${foreign === 1 ? "it isn't" : "they aren't"} touched. Delete ${foreign === 1 ? "it" : "them"} one by one in Backup & restore if you're sure.`,
    );
  }
  if (restoring) notes.push(`${plural(restoring, "backup")} you have open in Restore ${restoring === 1 ? "is" : "are"} kept.`);
  return done("old_backups", matches, notes, (step) =>
    applyEach(matches, step, async (m) => {
      const record = recordOf.get(m.id);
      // Opened in Restore since this was selected: leave it for the restore.
      if (!record || localRestoreRefs().has(m.id)) return false;
      return local.remove(record).catch(() => false);
    }),
  );
}

/* ───────────────────────────── temporary files ───────────────────────────── */

/** Folders under .backup-work that hold many independent items; each child is judged on its own. */
const CONTAINERS = new Set(["incoming", "exports"]);

async function selectTemp(env: SelectEnv): Promise<Selection> {
  const root = workDir();
  const notes: string[] = [];
  const running = activeJob();
  if (running && running.id !== env.jobId) {
    notes.push("A backup, restore or cleanup is running right now and its temporary files are in use. Try again when it finishes.");
    return done("temp", [], notes, async () => ({ count: 0, bytes: 0 }));
  }
  const entries: { rel: string; abs: string }[] = [];
  for (const name of await fsp.readdir(root).catch(() => [] as string[])) {
    const abs = path.join(root, name);
    const st = await fsp.lstat(abs).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory() && CONTAINERS.has(name)) {
      for (const child of await fsp.readdir(abs).catch(() => [] as string[])) entries.push({ rel: `${name}/${child}`, abs: path.join(abs, child) });
    } else {
      entries.push({ rel: name, abs });
    }
  }
  const matches: Match[] = [];
  let recent = 0;
  let staged = 0;
  for (const e of entries) {
    const size = await treeSize(e.abs);
    const newest = size.newest;
    // Still used by Backup & restore (a build, a staging folder, an archive a restore token points
    // at, an upload in progress), or too fresh to judge.
    if (isWorkPathHeld(e.abs) || env.now - newest < TEMP_GRACE_MS) {
      recent++;
      continue;
    }
    // A staged restore waits for "Restart now"; the launcher swaps it in on the next launch. The
    // backup page prunes stale ones after a day, and so does this.
    if (/^restore-/.test(e.rel) && env.now - newest < DAY) {
      const plan = await fsp.lstat(path.join(e.abs, "restore-plan.json")).catch(() => null);
      if (plan) {
        staged++;
        continue;
      }
    }
    if (env.before && newest >= env.before.getTime()) continue;
    matches.push({ id: e.rel, label: e.rel, date: new Date(newest || Date.now()).toISOString(), bytes: size.bytes });
  }
  if (recent) notes.push(`${plural(recent, "item")} in use or from the last hour ${recent === 1 ? "is" : "are"} kept.`);
  if (staged) notes.push("A restore is staged and waiting for a restart, so its files are kept.");
  return done("temp", matches, notes, (step) =>
    applyEach(matches, step, async (m) => {
      const abs = path.join(root, ...m.id.split("/"));
      // Held since the preview (an upload or restore started in the meantime): leave it.
      return isWorkPathHeld(abs) ? false : removeInsideData(abs);
    }),
  );
}

export const DISK_SELECTORS = {
  orphan_files: selectOrphans,
  safety_copies: selectSafetyCopies,
  old_backups: selectOldBackups,
  temp: selectTemp,
} as const;
