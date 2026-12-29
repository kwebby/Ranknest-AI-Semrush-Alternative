/**
 * What the data folder holds, by area — the "This computer" card and the usage bar.
 *
 * Two sources, because neither alone is the truth:
 *  - The database is one folder (pgdata) holding many features. Its tables are sized with
 *    pg_total_relation_size (heap + TOAST + indexes) and filed under an area by
 *    areaForTable. pg_database_size is NOT used: it leaves out WAL and every other database in
 *    the cluster, and read 30 MB against 77 MB on disk in testing.
 *  - Everything else is walked on disk. What the tables do not account for inside pgdata (WAL,
 *    catalogs, the template databases the vector extension bloats) is "Database engine" — a
 *    ~38 MB floor no cleanup gives back.
 *
 * The walk covers the whole data folder, so the areas add up to what `du` reports. It runs
 * asynchronously and is cached for a minute; ?refresh=1 (and every cleanup) bypasses it.
 *
 * Server-only.
 */

import fs, { promises as fsp } from "node:fs";
import path from "node:path";
import { pg } from "@/lib/db/pg";
import { dataDir, isInside } from "@/lib/backup/paths";
import {
  BACKUP_EXT,
  FILE_AREAS,
  FILE_AREA_STORAGE,
  STORAGE_AREA_LABELS,
  areaForTable,
  type StorageArea,
  type StorageAreaId,
  type StorageSummary,
} from "@/lib/backup/types";
import { treeSize } from "./fsutil";
import { isSafetyCopyName, isSetAsideDatabaseName, localBackupsDir } from "./disk-targets";
import { SET_ASIDE_AREA_ID, SET_ASIDE_AREA_LABEL } from "./targets";

const CACHE_MS = 60_000;

/** Small files the app rebuilds on its own. */
const CACHE_FILES = new Set(["image-models-cache.json"]);
/** In <data>/.data: the history write buffer (node:sqlite) is history; the rest are caches. */
const HISTORY_BUFFER_RE = /^seofy\.db(-wal|-shm|-journal)?$/;

const RECLAIMABLE: Record<StorageAreaId, StorageArea["reclaimable"]> = {
  history: "yes",
  gsc: "partly",
  kb: "yes",
  brain: "partly",
  chat: "no",
  flows: "yes",
  planner: "yes",
  carousels: "yes",
  thumbs: "yes",
  x_master: "partly",
  trends: "partly",
  brand: "no",
  library: "partly",
  other_db: "no",
  db_overhead: "no",
  safety_copies: "yes",
  backups: "partly",
  crawler: "yes",
  caches: "no",
  temp: "partly",
};

const NOTES: Partial<Record<StorageAreaId, string>> = {
  db_overhead:
    "The database engine itself: write-ahead log, system catalogs and templates. About 38 MB of it is a fixed floor that no cleanup can reclaim.",
  gsc: "Cached reports can be cleared; your Google sign-in, property list and URL inspection results stay.",
  brain: "Activity can be forgotten; notes you asked chat to remember stay.",
  x_master: "Old indexed posts, unused ideas and unused files can be cleared; profiles, drafts and the voice index stay.",
  trends: "Old RSS items can be cleared; each feed keeps its newest items.",
  chat: "Managed from AI chat.",
  brand: "Managed from Brand Voice.",
  other_db: "Settings files and data not listed above.",
  crawler: "Can be removed, and installed again later from Storage & cleanup or System status.",
  caches: "Rebuilt automatically when needed.",
  backups: "The newest backup this computer made is always kept, and another computer's backups in a shared folder are never touched.",
  safety_copies: "Copies of your data a restore kept from before it replaced them.",
};

interface Tally {
  bytes: number;
  rows?: number;
  files?: number;
  note?: string;
}

class Areas {
  readonly map = new Map<StorageAreaId, Tally>();
  add(id: StorageAreaId, t: Partial<Tally>): void {
    const cur = this.map.get(id) ?? { bytes: 0 };
    cur.bytes += t.bytes ?? 0;
    if (t.rows !== undefined) cur.rows = (cur.rows ?? 0) + t.rows;
    if (t.files !== undefined) cur.files = (cur.files ?? 0) + t.files;
    if (t.note) cur.note = t.note;
    this.map.set(id, cur);
  }
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Every public table's on-disk size and exact row count. Null when the database is down. */
async function tableSizes(): Promise<{ name: string; bytes: number; rows: number }[] | null> {
  const db = await pg();
  if (!db) return null;
  try {
    const { rows } = await db.query<{ name: string; bytes: number | string }>(
      `SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    );
    if (!rows.length) return [];
    const counts = await db.query<{ name: string; n: number | string }>(
      rows.map((r) => `SELECT ${`'${r.name.replace(/'/g, "''")}'`} AS name, count(*)::bigint AS n FROM ${ident(r.name)}`).join(" UNION ALL "),
    );
    const countOf = new Map(counts.rows.map((r) => [r.name, Number(r.n)]));
    return rows.map((r) => ({ name: r.name, bytes: Number(r.bytes), rows: countOf.get(r.name) ?? 0 }));
  } catch (err) {
    console.error("[storage] table sizes failed:", (err as Error).message);
    return null;
  }
}

function disk(dir: string): StorageSummary["disk"] {
  try {
    const st = fs.statfsSync(dir);
    return { freeBytes: Number(st.bavail) * Number(st.bsize), totalBytes: Number(st.blocks) * Number(st.bsize) };
  } catch {
    return null;
  }
}

/** The `.rnbackup` files directly inside a folder (what the local destination lists), not the folder's whole tree. */
async function backupFilesIn(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith(BACKUP_EXT) || name.startsWith(".")) continue;
    const st = await fsp.lstat(path.join(dir, name)).catch(() => null);
    if (!st?.isFile()) continue;
    bytes += st.size;
    files++;
  }
  return { bytes, files };
}

async function compute(): Promise<StorageSummary> {
  const root = dataDir();
  const areas = new Areas();

  // Where each top-level name of the data folder goes. File areas are matched on their first
  // path segment; x-master/ as a whole is X Master's.
  const fileAreaByTop = new Map<string, StorageAreaId>();
  for (const a of FILE_AREAS) fileAreaByTop.set(a.rel.split("/")[0], FILE_AREA_STORAGE[a.id]);

  // The backups folder can be anywhere the user picked, including the data folder itself or a
  // folder that holds it (~/Documents). Only a folder strictly inside the data folder is walked
  // as a whole; otherwise the area is the backup files in it, never everything next to them.
  const backupsDir = await localBackupsDir();
  const backupsAtRoot = path.resolve(backupsDir) === path.resolve(root);
  const backupsInside = isInside(root, backupsDir) && !backupsAtRoot;
  const backupsTop = backupsInside ? path.relative(root, backupsDir).split(path.sep)[0] : null;

  let names: string[] = [];
  try {
    names = await fsp.readdir(root);
  } catch {
    names = [];
  }

  let pgdataBytes = 0;
  const setAside = { names: [] as string[], bytes: 0, files: 0 };
  for (const name of names) {
    const abs = path.join(root, name);
    if (name === "pgdata") {
      pgdataBytes = (await treeSize(abs)).bytes;
      continue;
    }
    if (isSetAsideDatabaseName(name)) {
      const size = await treeSize(abs);
      if (!size.bytes && !size.files) continue;
      setAside.names.push(name);
      setAside.bytes += size.bytes;
      setAside.files += size.files;
      continue;
    }
    if (name === ".data") {
      for (const child of await fsp.readdir(abs).catch(() => [] as string[])) {
        const size = await treeSize(path.join(abs, child));
        areas.add(HISTORY_BUFFER_RE.test(child) ? "history" : "caches", { bytes: size.bytes, files: size.files });
      }
      continue;
    }
    const size = await treeSize(abs);
    if (!size.bytes && !size.files) continue;
    let area: StorageAreaId;
    if (fileAreaByTop.has(name)) area = fileAreaByTop.get(name)!;
    else if (name === backupsTop) area = "backups";
    else if (backupsAtRoot && name.endsWith(BACKUP_EXT)) area = "backups";
    else if (name === ".backup-work") area = "temp";
    else if (name === "crawler") area = "crawler";
    else if (isSafetyCopyName(name)) area = "safety_copies";
    else if (CACHE_FILES.has(name)) area = "caches";
    else area = "other_db";
    areas.add(area, { bytes: size.bytes, files: size.files });
  }
  // A backups folder the user picked elsewhere still takes space on this computer — its
  // backup files, that is: the folder may also hold the data folder or anything else of theirs.
  if (!backupsInside && !backupsAtRoot) {
    const size = await backupFilesIn(backupsDir);
    if (size.bytes) areas.add("backups", { bytes: size.bytes, files: size.files, note: `Stored in ${backupsDir}.` });
  }

  const tables = await tableSizes();
  if (tables) {
    let tableBytes = 0;
    for (const t of tables) {
      tableBytes += t.bytes;
      areas.add(areaForTable(t.name), { bytes: t.bytes, rows: t.rows });
    }
    areas.add("db_overhead", { bytes: Math.max(0, pgdataBytes - tableBytes) });
  } else if (pgdataBytes) {
    areas.add("db_overhead", {
      bytes: pgdataBytes,
      note: "The database could not be opened just now, so its contents can't be broken down by tool.",
    });
  }

  const out: StorageArea[] = [];
  for (const id of Object.keys(STORAGE_AREA_LABELS) as StorageAreaId[]) {
    const t = areas.map.get(id);
    if (!t || (!t.bytes && id !== "db_overhead")) continue;
    const area: StorageArea = { id, label: STORAGE_AREA_LABELS[id], bytes: t.bytes, reclaimable: RECLAIMABLE[id] };
    if (t.rows !== undefined) area.rows = t.rows;
    if (t.files !== undefined) area.files = t.files;
    const note = t.note ?? NOTES[id];
    if (note) area.note = note;
    out.push(area);
  }
  if (setAside.bytes) {
    const one = setAside.names.length === 1;
    out.push({
      id: SET_ASIDE_AREA_ID,
      label: SET_ASIDE_AREA_LABEL,
      bytes: setAside.bytes,
      files: setAside.files,
      reclaimable: "no",
      note: `${setAside.names.join(", ")} in your data folder ${one ? "is a database" : "are databases"} put aside by hand, and may hold the only copy of older data, so Storage & cleanup never deletes ${one ? "it" : "them"}. Once you're sure you don't need ${one ? "it" : "them"}, delete ${one ? "it" : "them"} yourself.`,
    });
  }
  return {
    dataDir: root,
    totalBytes: out.reduce((s, a) => s + a.bytes, 0),
    disk: disk(root),
    areas: out,
    scannedAt: new Date().toISOString(),
  };
}

type Cache = { at: number; value: StorageSummary } | null;
const g = globalThis as typeof globalThis & { __rnStorageCache?: Cache; __rnStoragePending?: Promise<StorageSummary> | null };

/** The summary, cached for a minute. Concurrent callers share one walk. */
export async function storageSummary(opts: { refresh?: boolean } = {}): Promise<StorageSummary> {
  const cached = g.__rnStorageCache;
  if (!opts.refresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  if (g.__rnStoragePending) return g.__rnStoragePending;
  const run = compute()
    .then((value) => {
      g.__rnStorageCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      g.__rnStoragePending = null;
    });
  g.__rnStoragePending = run;
  return run;
}

/** After anything that changes sizes (a cleanup, a compaction): the next read walks again. */
export function invalidateStorageSummary(): void {
  g.__rnStorageCache = null;
}
