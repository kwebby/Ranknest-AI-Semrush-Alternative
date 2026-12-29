/**
 * File-system helpers for Storage & cleanup: sizing folders without blocking the server, and
 * the one guarded remove every cleanup deletion goes through.
 *
 * Nothing here follows a symlink. A link inside the data folder can point anywhere (a user's
 * Dropbox, their home folder), so it is neither counted nor descended into, and a removal whose
 * real path leaves the data folder is refused.
 *
 * Server-only.
 */

import { promises as fsp, type Stats } from "node:fs";
import path from "node:path";
import { dataDir, isInside } from "@/lib/backup/paths";

export interface TreeSize {
  bytes: number;
  files: number;
  /** Newest modification time anywhere in the tree (ms), 0 when empty or missing. */
  newest: number;
}

const EMPTY: TreeSize = { bytes: 0, files: 0, newest: 0 };

async function lstat(p: string): Promise<Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch {
    return null;
  }
}

/**
 * Size of a file or folder, walked asynchronously. Directories are read one at a time and their
 * entries stat'ed in small batches, so a 700 MB Python venv never opens thousands of handles at
 * once or stalls the event loop.
 */
export async function treeSize(target: string): Promise<TreeSize> {
  const st = await lstat(target);
  if (!st || st.isSymbolicLink()) return { ...EMPTY };
  if (st.isFile()) return { bytes: st.size, files: 1, newest: st.mtimeMs };
  if (!st.isDirectory()) return { ...EMPTY };
  const out: TreeSize = { bytes: 0, files: 0, newest: st.mtimeMs };
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop()!;
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (let i = 0; i < names.length; i += 64) {
      const batch = names.slice(i, i + 64).map((n) => path.join(dir, n));
      const stats = await Promise.all(batch.map(lstat));
      stats.forEach((s, j) => {
        if (!s || s.isSymbolicLink()) return;
        if (s.isDirectory()) {
          stack.push(batch[j]);
          if (s.mtimeMs > out.newest) out.newest = s.mtimeMs;
        } else if (s.isFile()) {
          out.bytes += s.size;
          out.files += 1;
          if (s.mtimeMs > out.newest) out.newest = s.mtimeMs;
        }
      });
    }
  }
  return out;
}

export interface FileEntry {
  /** Relative to the listed root, forward slashes. */
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
}

/** Every regular file under `root` (recursive, symlinks skipped). Missing root → []. */
export async function listFiles(root: string): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  const stack: string[] = [""];
  while (stack.length) {
    const relDir = stack.pop()!;
    const dir = relDir ? path.join(root, relDir) : root;
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (let i = 0; i < names.length; i += 64) {
      const batch = names.slice(i, i + 64);
      const stats = await Promise.all(batch.map((n) => lstat(path.join(dir, n))));
      stats.forEach((s, j) => {
        if (!s || s.isSymbolicLink()) return;
        const rel = relDir ? `${relDir}/${batch[j]}` : batch[j];
        if (s.isDirectory()) stack.push(rel);
        else if (s.isFile()) out.push({ rel, abs: path.join(root, ...rel.split("/")), size: s.size, mtimeMs: s.mtimeMs });
      });
    }
  }
  return out;
}

/** Real path of the data folder, resolved once per call (it can itself be a symlink). */
async function realDataDir(): Promise<string> {
  const dir = dataDir();
  try {
    return await fsp.realpath(dir);
  } catch {
    return path.resolve(dir);
  }
}

/**
 * The only way cleanup deletes a path on disk. Refuses (returns false, deletes nothing) unless
 * the target sits strictly inside the data folder — checked on the resolved path AND on the real
 * path of its parent, so a symlinked folder cannot carry a removal outside — and is not the live
 * database or anything inside it.
 */
export async function removeInsideData(target: string): Promise<boolean> {
  const root = path.resolve(dataDir());
  const abs = path.resolve(target);
  if (abs === root || !isInside(root, abs)) return false;
  const live = path.join(root, "pgdata");
  if (isInside(live, abs)) return false;
  const realRoot = await realDataDir();
  let realParent: string;
  try {
    realParent = await fsp.realpath(path.dirname(abs));
  } catch {
    return false;
  }
  const realAbs = path.join(realParent, path.basename(abs));
  if (realAbs === realRoot || !isInside(realRoot, realAbs) || isInside(path.join(realRoot, "pgdata"), realAbs)) return false;
  const st = await lstat(realAbs);
  if (!st) return false;
  try {
    if (st.isDirectory()) await fsp.rm(realAbs, { recursive: true, force: true });
    else await fsp.unlink(realAbs);
    return true;
  } catch {
    return false;
  }
}

/** Remove now-empty sub-folders under `root` (never `root` itself). Best-effort. */
export async function pruneEmptyDirs(root: string): Promise<void> {
  const walk = async (dir: string): Promise<boolean> => {
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return false;
    }
    let empty = true;
    for (const n of names) {
      const p = path.join(dir, n);
      const st = await lstat(p);
      if (st?.isDirectory() && !st.isSymbolicLink()) {
        if (!(await walk(p))) empty = false;
      } else {
        empty = false;
      }
    }
    if (empty && dir !== root) {
      try {
        await fsp.rmdir(dir);
      } catch {
        return false;
      }
    }
    return empty;
  };
  await walk(root);
}
