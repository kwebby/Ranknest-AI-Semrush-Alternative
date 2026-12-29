/**
 * The file areas a full backup carries (FILE_AREAS in ./types): walking them, and sizing folders.
 *
 * Symlinks are skipped, never followed: a link inside a data folder could point anywhere on the
 * disk, and a backup must only ever contain the app's own files. `carry` files (the Google
 * sign-in fallback in seofy-data) never leave the machine, so they are skipped here too.
 * Server-only.
 */

import fsp from "node:fs/promises";
import path from "node:path";
import { dataDir } from "./paths";
import { FILE_AREAS, type BackupFileAreaEntry, type DestinationId, type FileAreaDef } from "./types";

export interface FileItem {
  area: FileAreaDef;
  /** Relative to the area folder, forward slashes. */
  rel: string;
  abs: string;
  size: number;
}

export interface FileWalk {
  areas: BackupFileAreaEntry[];
  items: FileItem[];
  bytes: number;
}

/** Finder litter; never worth carrying to another machine. */
const SKIP_NAMES = new Set([".DS_Store"]);

/** Archive entry path for a file: `files/<area rel>/<path>`. */
export function fileEntryName(item: { area: FileAreaDef; rel: string }): string {
  return `files/${item.area.rel}/${item.rel}`;
}

/**
 * The area an archive entry belongs to and its path inside it, or null for anything outside
 * the known areas. Longest `rel` first, so `x-master/assets/…` never matches a shorter area.
 */
export function areaForEntry(entryName: string): { area: FileAreaDef; rel: string } | null {
  if (!entryName.startsWith("files/")) return null;
  const rest = entryName.slice("files/".length);
  const areas = [...FILE_AREAS].sort((a, b) => b.rel.length - a.rel.length);
  for (const area of areas) {
    const prefix = `${area.rel}/`;
    if (rest.startsWith(prefix) && rest.length > prefix.length) return { area, rel: rest.slice(prefix.length) };
  }
  return null;
}

export function isCarryFile(area: FileAreaDef, rel: string): boolean {
  return !!area.carry?.includes(rel);
}

/** Every regular file in every area, with sizes. Missing folders count as empty. */
export async function walkFileAreas(signal?: AbortSignal): Promise<FileWalk> {
  const root = dataDir();
  const items: FileItem[] = [];
  const areas: BackupFileAreaEntry[] = [];
  for (const area of FILE_AREAS) {
    const base = path.join(root, ...area.rel.split("/"));
    let files = 0;
    let bytes = 0;
    const visit = async (dir: string, relDir: string): Promise<void> => {
      if (signal?.aborted) throw Object.assign(new Error("canceled"), { name: "AbortError" });
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        if (SKIP_NAMES.has(e.name)) continue;
        const rel = relDir ? `${relDir}/${e.name}` : e.name;
        const abs = path.join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          await visit(abs, rel);
          continue;
        }
        if (!e.isFile() || isCarryFile(area, rel)) continue;
        try {
          const st = await fsp.lstat(abs);
          if (!st.isFile()) continue;
          items.push({ area, rel, abs, size: st.size });
          files++;
          bytes += st.size;
        } catch {
          // Deleted while we looked: it is simply not part of this backup.
        }
      }
    };
    await visit(base, "");
    areas.push({ id: area.id, rel: area.rel, files, bytes });
  }
  return { areas, items, bytes: areas.reduce((n, a) => n + a.bytes, 0) };
}

/** Total bytes of the regular files under `dir` (symlinks not followed; 0 when missing). */
export async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  const visit = async (d: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await visit(abs);
      else if (e.isFile()) {
        try {
          total += (await fsp.lstat(abs)).size;
        } catch {
          // gone
        }
      }
    }
  };
  await visit(dir);
  return total;
}

/* ───────────────────────────── .backup-work housekeeping ───────────────────────────── */

const DAY_MS = 24 * 60 * 60 * 1000;
const w = globalThis as typeof globalThis & { __rnBackupWorkHeld?: Map<string, number> };
function held(): Map<string, number> {
  if (!w.__rnBackupWorkHeld) w.__rnBackupWorkHeld = new Map();
  return w.__rnBackupWorkHeld;
}

/**
 * Mark a path under .backup-work as in use (a build folder, a staging folder, a downloaded
 * archive a restore token points at) so housekeeping never deletes it. Returns the release.
 */
export function holdWorkPath(p: string): () => void {
  const key = path.resolve(p);
  held().set(key, (held().get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (held().get(key) ?? 1) - 1;
    if (n <= 0) held().delete(key);
    else held().set(key, n);
  };
}

/**
 * Whether something holds `p`, a path inside it, or a folder containing it (holdWorkPath).
 * Cleanup's temporary-files target asks this before deleting anything under .backup-work.
 */
export function isWorkPathHeld(p: string): boolean {
  const key = path.resolve(p);
  for (const h of held().keys()) if (h === key || h.startsWith(key + path.sep) || key.startsWith(h + path.sep)) return true;
  return false;
}

/**
 * Delete .backup-work leftovers older than a day that nothing holds: builds and staging folders
 * from a run the app quit in the middle of, downloads and uploads nobody restored, settings
 * exports nobody saved. Returns how many entries went.
 */
export async function pruneStaleWork(root: string, maxAgeMs = DAY_MS): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  const sweep = async (dir: string, nested: Set<string>): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (nested.has(e.name) && e.isDirectory()) {
        await sweep(abs, new Set());
        continue;
      }
      if (isWorkPathHeld(abs)) continue;
      try {
        const st = await fsp.lstat(abs);
        if (st.mtimeMs > cutoff) continue;
        await fsp.rm(abs, { recursive: true, force: true });
        removed++;
      } catch {
        // raced with something else: leave it for next time
      }
    }
  };
  await sweep(root, new Set(["incoming", "exports"]));
  if (removed) console.log(`[backup] removed ${removed} stale item(s) from .backup-work`);
  return removed;
}

/* ───────────────────────────── backups a restore has open ───────────────────────────── */

interface RestoreHold {
  destination: DestinationId;
  ref: string;
  at: number;
}

const rh = globalThis as typeof globalThis & { __rnRestoreRefHolds?: Map<string, RestoreHold> };
function restoreHolds(): Map<string, RestoreHold> {
  if (!rh.__rnRestoreRefHolds) rh.__rnRestoreRefHolds = new Map();
  return rh.__rnRestoreRefHolds;
}

/**
 * The backup a restore flow (keyed by its token) is reading, from the moment inspect starts.
 * Retention and cleanup skip it, so a scheduled backup's "keep the last N" can never delete
 * the very backup the user is about to restore. Lives here rather than in ./restore so
 * retention can read it without importing the restore module (and, through it, create).
 */
export function holdRestoreRef(key: string, destination: DestinationId, ref: string): void {
  restoreHolds().set(key, { destination, ref, at: Date.now() });
}

export function releaseRestoreRef(key: string): void {
  restoreHolds().delete(key);
}

/**
 * Every backup a restore still has open: inspected and not yet staged, discarded or a day old
 * (the same day a restore token lives). Re-exported by ./restore.
 */
export function openRestoreRefs(): { destination: DestinationId; ref: string }[] {
  const cutoff = Date.now() - DAY_MS;
  const out: { destination: DestinationId; ref: string }[] = [];
  for (const [key, h] of restoreHolds()) {
    if (h.at < cutoff) restoreHolds().delete(key);
    else out.push({ destination: h.destination, ref: h.ref });
  }
  return out;
}
