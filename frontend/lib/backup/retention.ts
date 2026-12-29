/**
 * "Keep the last N" per destination, applied after each successful upload there. Newest are
 * kept (by the backup's own creation time, not the file's), the one just uploaded is never a
 * candidate, and a failure to delete one old backup is logged and skipped — retention must
 * never turn a successful backup into a failed one.
 *
 * What is never deleted here, whatever N says:
 *   - another computer's backups (or ones that do not say which computer made them): a Drive
 *     folder, a Supabase user or a synced local folder can be shared by several machines, and
 *     one computer's daily runs must not push out another's weekly one. They stay listed for
 *     restore and can be deleted by hand;
 *   - a backup a restore flow has open (./files openRestoreRefs), which counts as kept;
 *   - "Back up first" snapshots count separately. Six per-target cleanups in one sitting must
 *     not push out the week's scheduled backups (or the snapshot from before the first
 *     cleanup), so snapshots never count towards N. They are kept on their own rule
 *     (snapshotsToPrune): within one cleanup session — snapshots less than SESSION_GAP_MS
 *     apart — only the oldest (everything from before the first deletion) and the newest
 *     (from just before the latest one) are kept; of what is left, the newest SNAPSHOT_KEEP
 *     or everything from the last SNAPSHOT_KEEP_MS, whichever keeps more. The rule runs after
 *     every delivery to a destination and on every GET /api/backup
 *     (pruneBeforeCleanupSnapshots), so snapshots do not pile up on a computer whose regular
 *     backups go elsewhere, or nowhere.
 *
 * Server-only.
 */

import { machineId } from "./config";
import { getDestination } from "./destinations";
import { openRestoreRefs } from "./files";
import { activeJob } from "./jobs";
import type { BackupConfig, BackupRecord, DestinationId } from "./types";

const SNAPSHOT_KEEP = 3;
const SNAPSHOT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** Snapshots closer together than this belong to one cleanup session. */
const SESSION_GAP_MS = 60 * 60 * 1000;

const time = (s: string) => {
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
};

/**
 * Which of this computer's "Back up first" snapshots go (see the header). `snaps` may be in any
 * order; `spared` ones are never returned and still count as kept.
 */
export function snapshotsToPrune(snaps: BackupRecord[], spared: (r: BackupRecord) => boolean, now = Date.now()): BackupRecord[] {
  const byTime = [...snaps].sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const doomed = new Set<BackupRecord>();
  // Sessions, oldest first: a gap of an hour or more starts a new one.
  let session: BackupRecord[] = [];
  const closeSession = () => {
    for (const r of session.slice(1, -1)) if (!spared(r)) doomed.add(r);
    session = [];
  };
  for (const r of byTime) {
    const prev = session.at(-1);
    if (prev && time(r.createdAt) - time(prev.createdAt) >= SESSION_GAP_MS) closeSession();
    session.push(r);
  }
  closeSession();
  // Then the age rule over what the sessions kept, newest first.
  byTime
    .filter((r) => !doomed.has(r))
    .reverse()
    .forEach((r, i) => {
      if (spared(r) || i < SNAPSHOT_KEEP || now - time(r.createdAt) < SNAPSHOT_KEEP_MS) return;
      doomed.add(r);
    });
  return byTime.filter((r) => doomed.has(r));
}

export function keepFor(config: BackupConfig, id: DestinationId): number {
  if (id === "local") return config.local.keep;
  if (id === "drive") return config.drive.keep;
  return config.supabase.keep;
}

export async function pruneDestination(
  id: DestinationId,
  keep: number,
  protectRef?: string,
): Promise<{ removed: string[]; failed: number }> {
  const removed: string[] = [];
  let failed = 0;
  if (!Number.isInteger(keep) || keep < 1) return { removed, failed };
  const dest = getDestination(id);
  let records: BackupRecord[];
  try {
    records = await dest.list();
  } catch (err) {
    console.warn(`[backup] retention: could not list ${id} backups:`, (err as Error).message);
    return { removed, failed };
  }
  let mine: string;
  try {
    mine = await machineId();
  } catch (err) {
    // Without this computer's id nothing can be told apart safely: prune nothing.
    console.warn(`[backup] retention: skipped for ${id}:`, (err as Error).message);
    return { removed, failed };
  }
  const open = new Set(openRestoreRefs().filter((h) => h.destination === id).map((h) => h.ref));
  const sorted = records.filter((r) => r.machineId === mine).sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const spared = (r: BackupRecord) => r.ref === protectRef || open.has(r.ref);

  const doomed: BackupRecord[] = [];
  let kept = 0;
  for (const r of sorted.filter((x) => x.trigger !== "before-cleanup")) {
    if (spared(r) || kept < keep) {
      kept++;
      continue;
    }
    doomed.push(r);
  }
  doomed.push(...snapshotsToPrune(sorted.filter((x) => x.trigger === "before-cleanup"), spared));

  for (const r of doomed) {
    try {
      await dest.remove(r.ref);
      removed.push(r.ref);
    } catch (err) {
      failed++;
      console.warn(`[backup] retention: could not remove an old ${id} backup:`, (err as Error).message);
    }
  }
  if (removed.length) {
    console.log(`[backup] retention: removed ${removed.length} old ${id} backup(s); keeping this computer's newest ${keep} and recent "Back up first" snapshots`);
  }
  return { removed, failed };
}

/**
 * Apply the snapshot rule to this computer's backups folder without a new backup arriving
 * there (GET /api/backup housekeeping): "Back up first" snapshots are made on the computer
 * whatever the schedule does, so they must not wait for a regular local backup to be thinned.
 * Never while a backup, restore or cleanup runs; never another computer's snapshots, nor one a
 * restore has open. Returns how many were removed.
 */
export async function pruneBeforeCleanupSnapshots(): Promise<number> {
  if (activeJob()) return 0;
  const dest = getDestination("local");
  let records: BackupRecord[];
  let mine: string;
  try {
    records = await dest.list();
    mine = await machineId();
  } catch (err) {
    console.warn("[backup] snapshot pruning skipped:", (err as Error).message);
    return 0;
  }
  const open = new Set(openRestoreRefs().filter((h) => h.destination === "local").map((h) => h.ref));
  const snaps = records.filter((r) => r.machineId === mine && r.trigger === "before-cleanup");
  let removed = 0;
  for (const r of snapshotsToPrune(snaps, (x) => open.has(x.ref))) {
    // A job may have started while the folder was being listed.
    if (activeJob()) break;
    try {
      await dest.remove(r.ref);
      removed++;
    } catch (err) {
      console.warn("[backup] could not remove an old \"Back up first\" snapshot:", (err as Error).message);
    }
  }
  if (removed) console.log(`[backup] removed ${removed} old "Back up first" snapshot(s) from this computer`);
  return removed;
}
