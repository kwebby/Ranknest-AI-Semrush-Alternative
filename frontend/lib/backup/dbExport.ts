/**
 * The database half of a backup: a LOGICAL export, one Postgres text-format COPY per table.
 *
 * Why not a copy of `pgdata` (or PGlite's dumpDataDir): the logical export is about 4× smaller
 * (measured 12 MB compressed against 51 MB for a 108 MB database), it can leave out the Google
 * sign-in row, and it still loads after a future PGlite / Postgres major upgrade, which a raw
 * data directory would not.
 *
 * Consistency: every COPY runs inside ONE `REPEATABLE READ READ ONLY` transaction while holding
 * the app's database gate (Pg.exclusive), so the tables are a single snapshot and no other
 * query can interleave on PGlite's single connection. The gate is held for the ~2 s the export
 * takes; queries from the rest of the app simply wait.
 *
 * COPY goes through PGlite's `/dev/blob`: `COPY (SELECT …) TO '/dev/blob'` hands the output back
 * as `result.blob`. A COPY that produced no rows returns NO blob at all — that is an empty
 * table, not an error. Generated columns (the `fts` tsvectors) are left out: Postgres
 * recomputes them on load, and COPY into them would fail.
 *
 * Big tables are exported in pieces. PGlite builds each COPY result in memory, so one COPY of
 * a table whose text runs to gigabytes would hold all of it at once (TOAST compression keeps
 * such a table small on disk, so its size gives no warning). Each table with more than one
 * page is read in ranges of heap pages (`ctid` ranges, a TID range scan), and the pieces are
 * appended to the table's one TSV. A range is bounded by ROWS, not pages: it ends at the page
 * of its N-th row (a ctid-only probe finds it), with N sized from the text per row the previous
 * range produced, aiming at EXPORT_PIECE_BYTES. Pages alone are no measure: PGlite never
 * vacuums on its own, so a knowledge base re-index leaves its old pages dead in front of the new
 * ones, and pages can hold one row or a dozen. A range that still comes back too large for one
 * COPY is read again with fewer rows. Heap order is what a whole-table COPY emits too, so the
 * file is byte for byte the same — the archive format and restore do not change. Server-only.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { PGlite, Results } from "@electric-sql/pglite";
import { pg } from "@/lib/db/pg";
import { bufferCount } from "@/lib/history/buffer";
import { historyStatus } from "@/lib/history/store";
import { breathe, ZIP_MAX_BYTES } from "./archive";
import { BackupError } from "./jobs";
import {
  GOOGLE_TOKENS_KEY,
  STORAGE_AREA_LABELS,
  areaForTable,
  formatBytes,
  type BackupColumn,
  type BackupTableEntry,
} from "./types";

export interface DbExportResult {
  tables: BackupTableEntry[];
  /** Sum of the TSV sizes. */
  bytes: number;
  pgVersion: string;
  /** Folder holding `<table>.tsv`, one per entry in `tables`. */
  dir: string;
}

/** Table names become archive paths and quoted identifiers: keep them boring. */
export const TABLE_NAME_RE = /^[A-Za-z0-9_]+$/;

/**
 * Largest one COPY result. PGlite holds it in memory, and a restore hands rows back to PGlite in
 * blocks cut at row ends, each in one ArrayBuffer, which some runtimes cannot allocate from
 * 2047 MiB. A range that reaches it is read again with fewer rows (down to one row at a time
 * within a page), so only a single row this large refuses the backup: it could never be restored.
 */
export const MAX_COPY_BLOB_BYTES = 2046 * 1024 * 1024;
/** Largest table export: a zip entry (no zip64) holds under 4 GiB. */
export const MAX_TABLE_EXPORT_BYTES = ZIP_MAX_BYTES;
/** Text each ranged COPY aims at. */
const EXPORT_PIECE_BYTES = 64 * 1024 * 1024;
/** A range's row count grows at most this much per step, so a jump in row size overshoots boundedly. */
const PIECE_GROWTH = 4;
/** Room kept free beyond what is written, so a backup never fills the disk to the last byte. */
const SPACE_MARGIN_BYTES = 64 * 1024 * 1024;

/** Test hooks (never set in the app): smaller sizes exercise the ranges and the refusal. */
function testLimit(name: "__rnBackupTestExportPieceBytes" | "__rnBackupTestMaxCopyBlobBytes", fallback: number): number {
  const v = (globalThis as Record<string, unknown>)[name];
  return typeof v === "number" && v > 0 ? v : fallback;
}

function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

function areaLabel(table: string): string {
  return STORAGE_AREA_LABELS[areaForTable(table)] ?? table;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The export columns of every table in `public`, in COPY order (generated columns excluded). */
export async function listTables(raw: PGlite): Promise<{ name: string; columns: BackupColumn[] }[]> {
  const { rows } = await raw.query<{ table_name: string; column_name: string; type: string }>(
    `SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      ORDER BY c.relname, a.attnum`,
  );
  const out = new Map<string, BackupColumn[]>();
  for (const r of rows) {
    if (!out.has(r.table_name)) out.set(r.table_name, []);
    out.get(r.table_name)!.push({ name: r.column_name, type: r.type });
  }
  return [...out.entries()].map(([name, columns]) => ({ name, columns }));
}

/**
 * Rows that are still in the node:sqlite history buffer (written while Postgres was not ready)
 * would be missing from the export. The history store flushes the buffer on its next
 * connection; asking for its status is that connection.
 */
async function drainHistoryBuffer(): Promise<void> {
  try {
    if (bufferCount() > 0) await historyStatus();
  } catch (err) {
    console.warn("[backup] could not flush the history buffer first:", (err as Error).message);
  }
}

/**
 * Export every table into `outDir/<table>.tsv`. `onTable` reports progress after each table.
 * Honours `signal` between tables and pieces (the transaction is rolled back). Before each
 * piece is written, the disk must have room for it plus `reserveBytes` (what the backup still
 * needs afterwards), or the export stops with "disk_full" instead of filling the disk.
 */
export async function exportDatabase(
  outDir: string,
  opts: { signal?: AbortSignal; onTable?: (done: number, total: number, table: string) => void; reserveBytes?: number } = {},
): Promise<DbExportResult> {
  await drainHistoryBuffer();
  const db = await pg();
  if (!db) {
    throw new BackupError("internal", "RanknestAI's database is not available right now, so a backup cannot be made. Restart the app and try again.");
  }
  await fsp.mkdir(outDir, { recursive: true });

  return db.exclusive(async (raw) => {
    await raw.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    let committed = false;
    try {
      const version = await raw.query<{ server_version: string }>("SHOW server_version");
      const pgVersion = version.rows[0]?.server_version ?? "";
      const all = await listTables(raw);
      const tables: BackupTableEntry[] = [];
      let bytes = 0;
      let done = 0;
      for (const t of all) {
        // A COPY runs inside PGlite without ever reaching the event loop. Other queries wait on
        // the gate anyway, but job polls and Cancel are answered between tables.
        await breathe();
        if (opts.signal?.aborted) throw new BackupError("canceled", "Canceled.");
        if (!TABLE_NAME_RE.test(t.name)) {
          console.warn("[backup] skipping a table with an unusual name");
          continue;
        }
        const file = path.join(outDir, `${t.name}.tsv`);
        const { rows, size } = await exportTable(raw, t, file, {
          signal: opts.signal,
          reserveBytes: opts.reserveBytes ?? 0,
          writtenBefore: bytes,
        });
        tables.push({ name: t.name, columns: t.columns, rows, bytes: size, file: `db/${t.name}.tsv` });
        bytes += size;
        done++;
        opts.onTable?.(done, all.length, t.name);
      }
      await raw.query("COMMIT");
      committed = true;
      return { tables, bytes, pgVersion, dir: outDir };
    } finally {
      if (!committed) await raw.query("ROLLBACK").catch(() => undefined);
    }
  });
}

/**
 * One table into `file`: a single COPY for a table of one page (or a partitioned parent),
 * otherwise ctid ranges appended in heap order (see the header). Returns rows and bytes.
 */
async function exportTable(
  raw: PGlite,
  t: { name: string; columns: BackupColumn[] },
  file: string,
  opts: { signal?: AbortSignal; reserveBytes: number; writtenBefore: number },
): Promise<{ rows: number; size: number }> {
  const cols = t.columns.map((c) => quoteIdent(c.name)).join(", ");
  // The Google sign-in never leaves the machine (restore carries the local one instead).
  const filters = t.name === "gsc_store" ? [`key <> '${GOOGLE_TOKENS_KEY}'`] : [];
  const { rows: sized } = await raw.query<{ pages: number }>(
    `SELECT (pg_relation_size(c.oid) / current_setting('block_size')::bigint)::int AS pages
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind = 'r'`,
    [t.name],
  );
  const pages = sized[0]?.pages ?? 0;
  const maxBlob = testLimit("__rnBackupTestMaxCopyBlobBytes", MAX_COPY_BLOB_BYTES);
  // Aim well below the one-COPY limit (only a test hook can bring the two close).
  const target = Math.min(testLimit("__rnBackupTestExportPieceBytes", EXPORT_PIECE_BYTES), Math.floor(maxBlob / PIECE_GROWTH));

  const select = (what: string, where: string[]) =>
    `SELECT ${what} FROM ${quoteIdent(t.name)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  /** Heap pages [from, to), or from `from` to the end when `to` is null. */
  const pageRange = (from: number, to: number | null) => [
    ...filters,
    `ctid >= '(${from},0)'::tid`,
    ...(to === null ? [] : [`ctid < '(${to},0)'::tid`]),
  ];
  const copy = (where: string[]) => raw.query(`COPY (${select(cols, where)}) TO '/dev/blob'`);

  const fh = await fsp.open(file, "w");
  let rows = 0;
  let size = 0;
  const append = async (res: Results<unknown>) => {
    const n = res.blob?.size ?? 0;
    if (size + n > MAX_TABLE_EXPORT_BYTES) {
      throw new BackupError(
        "internal",
        `Your ${areaLabel(t.name)} data is larger than 4 GB, more than a backup can hold yet. Remove old items in Storage & cleanup, then try again.`,
      );
    }
    if (n > 0) {
      const free = freeBytes(path.dirname(file));
      const need = n + opts.reserveBytes + SPACE_MARGIN_BYTES;
      if (free !== null && free < need) {
        throw new BackupError(
          "disk_full",
          `Not enough free disk space for this backup: it needs more than ${formatBytes(opts.writtenBefore + size + need)} while it is being made, and ${formatBytes(free)} is free.`,
        );
      }
      const stream = Readable.fromWeb(res.blob!.stream() as unknown as WebReadableStream<Uint8Array>);
      for await (const chunk of stream as AsyncIterable<Uint8Array>) await fh.write(chunk);
    }
    rows += res.affectedRows ?? 0;
    size += n;
  };
  /**
   * Pages [from, to) whose rows are too much text for one COPY: their rows one at a time, in
   * heap order (ctid order). Only a single row that large is refused.
   */
  const copyByRow = async (from: number, to: number) => {
    const { rows: tids } = await raw.query<{ c: string }>(`${select("ctid::text AS c", pageRange(from, to))} ORDER BY ctid`);
    for (const { c } of tids) {
      const res = await copy([...filters, `ctid = '${c}'::tid`]);
      if ((res.blob?.size ?? 0) >= maxBlob) {
        throw new BackupError(
          "internal",
          `This backup cannot include your ${areaLabel(t.name)} data yet: one of its items is too large to restore (over 2 GB on its own). Remove that item in Storage & cleanup, then try again.`,
        );
      }
      await append(res);
      if (opts.signal?.aborted) throw new BackupError("canceled", "Canceled.");
    }
  };

  try {
    if (pages <= 1) {
      const res = await copy(filters);
      if ((res.blob?.size ?? 0) < maxBlob) await append(res);
      else if (pages === 1) await copyByRow(0, 1);
      else throw new BackupError("internal", `This backup cannot include your ${areaLabel(t.name)} data yet: it is too large to restore in one piece.`);
      return { rows, size };
    }
    let start = 0;
    let want = 1;
    for (;;) {
      // The page holding the `want`-th row from `start` on: a ctid-only TID range scan that
      // stops there, so pages of deleted rows cost only their heap reads and never stretch a
      // range. Only where a range ends depends on the scan order; ranges always follow on from
      // each other, so every row is exported whatever plan Postgres picks.
      const { rows: probed } = await raw.query<{ hi: string | null; n: number }>(
        `SELECT max(ctid)::text AS hi, count(*)::int AS n FROM (${select("ctid", pageRange(start, null))} LIMIT ${want}) s`,
      );
      const found = probed[0]?.n ?? 0;
      if (!found || !probed[0].hi) break;
      const end = parseInt(probed[0].hi.slice(1), 10) + 1;
      // Fewer rows left than wanted: this range takes the rest. The last range is open-ended,
      // so a page added since the size was read is still covered.
      const last = found < want || end >= pages;
      const res = await copy(pageRange(start, last ? null : end));
      const n = res.blob?.size ?? 0;
      const got = res.affectedRows ?? 0;
      if (n >= maxBlob) {
        // Rows far larger than those before them: nothing is written; read fewer rows again,
        // and a single page row by row.
        if (want > 1) {
          want = Math.max(1, Math.min(want - 1, Math.floor((got * target) / n)));
          continue;
        }
        await copyByRow(start, end);
      } else {
        await append(res);
      }
      if (last) break;
      start = end;
      // Aim the next range at the target from this one's text per row, growing at most 4x.
      want = Math.max(1, Math.min(got * PIECE_GROWTH, Math.floor((target * got) / Math.max(1, n))));
      await breathe();
      if (opts.signal?.aborted) throw new BackupError("canceled", "Canceled.");
    }
  } finally {
    await fh.close();
  }
  return { rows, size };
}
