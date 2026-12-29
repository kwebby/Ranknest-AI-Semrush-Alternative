/**
 * "This computer": `.rnbackup` files in one folder — `<data>/backups` unless the user picked
 * another in Settings (BackupConfig.local.dir).
 *
 * A backup's ref is its file name. Only plain `.rnbackup` files directly inside the folder are
 * ever listed, read or deleted, so a crafted ref cannot reach anything else on the disk. Files
 * are copied in under a hidden `.partial` name and renamed into place when complete, so a
 * half-written backup is never listed (or pruned, or restored). The listing reads each file's
 * manifest (the first few KB) and caches it by path + mtime + size. What a copy leaves when the
 * app quits in the middle of it is swept a day later (sweepLocalLeftovers). Server-only.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { readManifest } from "../archive";
import { readBackupConfig } from "../config";
import { activeJob, BackupError } from "../jobs";
import { defaultLocalBackupsDir, isInside } from "../paths";
import {
  BACKUP_EXT,
  backupFileName,
  type BackupDestination,
  type BackupManifest,
  type BackupRecord,
  type DestinationStatus,
} from "../types";

type Progress = (doneBytes: number, totalBytes: number) => void;

interface CacheEntry {
  mtimeMs: number;
  size: number;
  record: BackupRecord;
}

const g = globalThis as typeof globalThis & { __rnLocalBackupCache?: Map<string, CacheEntry> };
function cache(): Map<string, CacheEntry> {
  if (!g.__rnLocalBackupCache) g.__rnLocalBackupCache = new Map();
  return g.__rnLocalBackupCache;
}

export async function localBackupsDir(): Promise<string> {
  const cfg = await readBackupConfig();
  return cfg.local.dir ?? defaultLocalBackupsDir();
}

function isBackupName(name: string): boolean {
  return (
    typeof name === "string" &&
    name.length > BACKUP_EXT.length &&
    name === path.basename(name) &&
    !name.startsWith(".") &&
    !/[\\/\0]/.test(name) &&
    name.toLowerCase().endsWith(BACKUP_EXT)
  );
}

/** The absolute path of a local backup, or BackupError("not_found"). */
export async function resolveLocalRef(ref: string): Promise<string> {
  const notFound = new BackupError("not_found", "That backup is no longer in the backups folder.");
  if (!isBackupName(ref)) throw notFound;
  const dir = await localBackupsDir();
  const file = path.join(dir, ref);
  if (!isInside(dir, file) || path.dirname(file) !== path.resolve(dir)) throw notFound;
  const st = await fsp.lstat(file).catch(() => null);
  if (!st || !st.isFile()) throw notFound;
  return file;
}

function abortError(): Error {
  return Object.assign(new Error("canceled"), { name: "AbortError" });
}

async function copyWithProgress(src: string, dest: string, onProgress: Progress, signal?: AbortSignal): Promise<void> {
  const total = (await fsp.stat(src)).size;
  let done = 0;
  onProgress(0, total);
  const count = async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const chunk of source) {
      done += chunk.length;
      onProgress(done, total);
      yield chunk;
    }
  };
  await pipeline(
    fs.createReadStream(src, { highWaterMark: 1 << 20 }),
    count,
    fs.createWriteStream(dest, { flags: "wx", mode: 0o600 }),
    signal ? { signal } : {},
  );
}

/**
 * Claim a free file name for this backup (`…-2.rnbackup` on a clash). The empty placeholder is
 * replaced by the real file with an atomic rename.
 */
async function reserveName(dir: string, manifest: BackupManifest): Promise<string> {
  const base = backupFileName(manifest.createdAt).slice(0, -BACKUP_EXT.length);
  for (let i = 1; i < 1000; i++) {
    const name = i === 1 ? `${base}${BACKUP_EXT}` : `${base}-${i}${BACKUP_EXT}`;
    try {
      const fh = await fsp.open(path.join(dir, name), "wx", 0o600);
      await fh.close();
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new BackupError("internal", "Could not find a free file name in the backups folder.");
}

async function writableDir(): Promise<string> {
  const dir = await localBackupsDir();
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.access(dir, fs.constants.W_OK);
  } catch {
    throw new BackupError("forbidden", `RanknestAI cannot write to the backups folder (${dir}). Choose another folder in Settings.`);
  }
  return dir;
}

/** Copy (or move, when `move`) a finished archive into the folder under its own name. */
async function place(
  archivePath: string,
  manifest: BackupManifest,
  onProgress: Progress,
  signal: AbortSignal | undefined,
  move: boolean,
): Promise<{ ref: string }> {
  const dir = await writableDir();
  const name = await reserveName(dir, manifest);
  const final = path.join(dir, name);
  const partial = path.join(dir, `.${name}.partial`);
  try {
    if (move) {
      try {
        const size = (await fsp.stat(archivePath)).size;
        await fsp.rename(archivePath, final);
        onProgress(size, size);
        return { ref: name };
      } catch (err) {
        // Another volume: fall back to copy + delete.
        if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      }
    }
    await copyWithProgress(archivePath, partial, onProgress, signal);
    if (signal?.aborted) throw abortError();
    await fsp.rename(partial, final);
    if (move) await fsp.rm(archivePath, { force: true });
    return { ref: name };
  } catch (err) {
    await fsp.rm(partial, { force: true }).catch(() => undefined);
    // Only the empty placeholder: a moved archive has already taken its place.
    const st = await fsp.stat(final).catch(() => null);
    if (st && st.size === 0) await fsp.rm(final, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Move a freshly built archive into the backups folder: a rename on the same volume (no second
 * copy on disk), a copy otherwise. create.ts uses this for the local destination, last, once
 * every remote destination has read the file.
 */
export function adoptIntoLocal(
  archivePath: string,
  manifest: BackupManifest,
  onProgress: Progress,
  signal?: AbortSignal,
): Promise<{ ref: string }> {
  return place(archivePath, manifest, onProgress, signal, true);
}

async function recordFor(file: string, name: string, st: fs.Stats): Promise<BackupRecord> {
  const hit = cache().get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.record;
  let record: BackupRecord;
  try {
    const m = await readManifest(file);
    record = {
      destination: "local",
      ref: name,
      name,
      createdAt: typeof m.createdAt === "string" ? m.createdAt : st.mtime.toISOString(),
      sizeBytes: st.size,
      appVersion: typeof m.appVersion === "string" ? m.appVersion : undefined,
      trigger: m.trigger,
      settingsIncluded: !!m.settings?.included,
      path: file,
      ...(typeof m.machineId === "string" && m.machineId ? { machineId: m.machineId } : {}),
    };
  } catch {
    // Unreadable (damaged, or not ours despite the name): listed so it can be deleted.
    record = { destination: "local", ref: name, name, createdAt: st.mtime.toISOString(), sizeBytes: st.size, path: file };
  }
  cache().set(file, { mtimeMs: st.mtimeMs, size: st.size, record });
  return record;
}

/** Exactly the names place() writes: `.<backup name>.partial` and the reserved `<backup name>`. */
const PARTIAL_RE = /^\.RanknestAI-backup-\d{4}-\d{2}-\d{2}-\d{4}(-\d{1,3})?\.rnbackup\.partial$/;
const PLACEHOLDER_RE = /^RanknestAI-backup-\d{4}-\d{2}-\d{2}-\d{4}(-\d{1,3})?\.rnbackup$/;
const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Delete what a copy into the backups folder leaves when the app quits mid-copy (a folder on
 * another volume; quitting during a scheduled backup or pressing Restart now): place()'s catch
 * never runs, so a hidden `.…rnbackup.partial` — possibly gigabytes — and the empty name it
 * reserved stay behind, and list() skips both, so nothing else would ever remove them. Only
 * those exact names, only regular files directly inside the folder, only once a day old, and
 * never while a backup (or a cleanup that backs up first) is running. Returns how many went.
 */
export async function sweepLocalLeftovers(): Promise<number> {
  if (activeJob()) return 0;
  const dir = await localBackupsDir();
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = Date.now() - LEFTOVER_AGE_MS;
  let removed = 0;
  for (const e of entries) {
    const partial = PARTIAL_RE.test(e.name);
    if (!e.isFile() || !(partial || PLACEHOLDER_RE.test(e.name))) continue;
    const file = path.join(dir, e.name);
    const st = await fsp.lstat(file).catch(() => null);
    if (!st || !st.isFile() || st.mtimeMs > cutoff || (!partial && st.size !== 0)) continue;
    try {
      await fsp.unlink(file);
      removed++;
    } catch {
      // gone already, or not ours to delete: leave it for next time
    }
  }
  if (removed) console.log(`[backup] removed ${removed} unfinished copy leftover(s) from the backups folder`);
  return removed;
}

export const localDestination: BackupDestination = {
  id: "local",

  /**
   * Saving needs write access; listing and restoring only need to read the folder. A folder
   * that became read-only (a volume remounted read-only after disk errors, changed permissions)
   * still shows its backups and can restore them: `read_only`, not ready, but listable.
   */
  async status(): Promise<DestinationStatus> {
    const dir = await localBackupsDir();
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.access(dir, fs.constants.W_OK);
      return { id: "local", ready: true, state: "ready", listable: true, message: `Backups are saved in ${dir}` };
    } catch {
      const readable = await fsp.readdir(dir).then(
        () => true,
        () => false,
      );
      if (readable) {
        return {
          id: "local",
          ready: false,
          state: "read_only",
          listable: true,
          message: `RanknestAI can read the backups in ${dir} but cannot save new ones there. Choose another folder for new backups.`,
        };
      }
      return {
        id: "local",
        ready: false,
        state: "unwritable",
        listable: false,
        message: `RanknestAI cannot write to ${dir}. Choose another folder for backups.`,
      };
    }
  },

  async list(): Promise<BackupRecord[]> {
    const dir = await localBackupsDir();
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const records: BackupRecord[] = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (!e.isFile() || !isBackupName(e.name)) continue;
      const file = path.join(dir, e.name);
      const st = await fsp.lstat(file).catch(() => null);
      // Empty files are names reserved by a copy still in progress.
      if (!st || !st.isFile() || st.size === 0) continue;
      seen.add(file);
      records.push(await recordFor(file, e.name, st));
    }
    for (const key of cache().keys()) if (path.dirname(key) === path.resolve(dir) && !seen.has(key)) cache().delete(key);
    return records.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  },

  upload(archivePath, manifest, onProgress, signal) {
    return place(archivePath, manifest, onProgress, signal, false);
  },

  async download(ref, toPath, onProgress, signal) {
    const file = await resolveLocalRef(ref);
    await copyWithProgress(file, toPath, onProgress, signal);
  },

  async remove(ref) {
    const file = await resolveLocalRef(ref);
    await fsp.unlink(file);
    cache().delete(file);
  },
};
