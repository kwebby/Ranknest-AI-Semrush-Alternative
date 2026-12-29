/**
 * Compacting the database: after a cleanup, and "Reclaim disk space" on its own.
 *
 * Deleting rows never shrinks pgdata: Postgres keeps dead rows until VACUUM. Plain VACUUM only
 * marks that space reusable — and it writes the write-ahead log (WAL) for every page it touches,
 * which PGlite keeps for reuse up to min_wal_size (80 MB) and cannot trim at runtime
 * (pg_reload_conf() is a no-op). Measured on the 108 MB user snapshot: deleting 22 MB, then a
 * whole-database VACUUM, took pgdata from 108 to 136 MB. The user saw the folder GROW after a
 * cleanup. So there is no whole-database plain VACUUM any more:
 *
 *  - After a cleanup ("vacuum" in CleanupRunRequest), only the tables the run actually changed
 *    are touched (planCompaction), and how depends on how much of each the run removed:
 *      · a material share (REWRITE_MIN_SHARE of its rows, or REWRITE_MIN_BYTES of estimated
 *        space) is rewritten with `VACUUM (FULL, ANALYZE) <table>`, then CHECKPOINT (which is
 *        when the old files are unlinked). A rewrite writes WAL for what is LEFT in the table,
 *        not for what was deleted, so emptying a cache writes almost nothing and the folder
 *        shrinks by about what the preview promised. Free space needed: those tables' size.
 *      · anything less gets a plain per-table `VACUUM (ANALYZE)`, which makes the space reusable
 *        for new rows. Rewriting a whole table to give back a few KB is the wrong trade: VACUUM
 *        FULL costs the same whatever was deleted.
 *    Tables with an HNSW index (kb_chunks, brain_nodes, chat_memories) are the expensive case.
 *    PGlite runs in-process and synchronously, so while a statement runs the Node event loop is
 *    blocked and no page, poll or chat stream answers. Rewriting one rebuilds its index — about
 *    7 ms a row measured (kb_chunks: 1,174 rows 8.3 s, 5,869 rows 43 s) — so it is rewritten
 *    only past the share threshold AND while it keeps at most HNSW_REWRITE_MAX_ROWS; a bigger
 *    one is left to "Reclaim disk space", which the user starts knowing it pauses the app.
 *    Their plain VACUUM runs with INDEX_CLEANUP OFF: index cleanup on HNSW repairs the graph
 *    around every dead row, and the first plain VACUUM of the user snapshot's kb_chunks took
 *    7.4 s that way against 67 ms without it. The dead rows' space in the table is still freed
 *    for reuse; their index entries wait for the next rewrite (they already did — nothing
 *    vacuumed these tables before this feature).
 *  - "Reclaim disk space" ("full") rewrites the whole database: VACUUM FULL, ANALYZE,
 *    CHECKPOINT. Free space needed: about the database's size.
 *
 * Two hard rules:
 *  - VACUUM cannot run inside a transaction block, so it goes out as its own top-level
 *    statement — never through connect()'s transaction client.
 *  - PGlite is ONE connection shared by the whole app. If a statement fails while a transaction
 *    is open, that connection rejects every later query ("current transaction is aborted")
 *    until someone issues ROLLBACK — i.e. history, chat, the KB and everything else would stop
 *    working until the app restarted. So any failure here is followed by ROLLBACK and a
 *    `SELECT 1` proving the connection answers again, before the error is reported.
 *
 * The before/after numbers returned here are measured, never estimated, so the user sees the
 * real effect — including when WAL growth eats the gain on disk.
 *
 * Server-only.
 */

import fs from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { pg, type Pg } from "@/lib/db/pg";
import { BackupError } from "@/lib/backup/jobs";
import { dataDir } from "@/lib/backup/paths";
import { formatBytes, type CleanupRunResult, type CleanupTargetId } from "@/lib/backup/types";
import { treeSize } from "./fsutil";
import { CLEANUP_TARGET_TABLES } from "./targets";

export type CompactMode = "vacuum" | "full";
export type CompactResult = NonNullable<CleanupRunResult["compact"]>;

/**
 * What a compaction reports. The contract fields (mode, before/after of the whole pgdata folder)
 * plus, for the targeted compaction after a cleanup, which tables were rewritten and how much they
 * shrank — so the page can say "freed inside the database" honestly when the folder itself did
 * not get smaller — which were only tidied, and how long an index rebuild held the app.
 */
export interface CompactOutcome extends CompactResult {
  /** Rewritten (VACUUM FULL). */
  tables?: string[];
  /** The rewritten tables' size (heap + TOAST + indexes) before and after; every table for "full". */
  tablesBeforeBytes?: number;
  tablesAfterBytes?: number;
  /** Tidied with a plain VACUUM: their freed space is reused inside the database. */
  tidied?: string[];
  /** Rewritten tables with an HNSW index, i.e. whose search index was rebuilt… */
  rebuilt?: string[];
  /** …and how long those rewrites held the database (and the whole app) in total. */
  pausedMs?: number;
  /** Why the database was not compacted. The deletions before it still stand. */
  skipped?: string;
  /** Why a table that qualified for a rewrite was only tidied (not enough free disk). */
  note?: string;
}

/** A rewrite is worth its cost once this run left at least this share of a table's rows dead… */
export const REWRITE_MIN_SHARE = 0.1;
/** …or (tables without an HNSW index) about this much space to give back. */
export const REWRITE_MIN_BYTES = 8 * 1024 * 1024;
/**
 * An HNSW-indexed table is rewritten after a cleanup only while it keeps at most this many rows:
 * about 15 s of rebuild at the ~7 ms a row measured, during which the whole app waits. Past it,
 * "Reclaim disk space" gives the space back when the user chooses to pause the app for it.
 */
export const HNSW_REWRITE_MAX_ROWS = 2000;

/** One table a cleanup changed, and what the compaction afterwards will do with it. */
export interface TableChange {
  name: string;
  /** Rows this run deleted or updated (each leaves a dead row behind); null without statistics. */
  changed: number | null;
  /** Live rows now. */
  rows: number;
  /** Heap + TOAST + indexes now, dead rows included. */
  bytes: number;
  /** Has an HNSW index: a rewrite rebuilds it, which is slow and blocks the app. */
  hnsw: boolean;
  /** Rewrite it (VACUUM FULL) rather than tidy it (plain VACUUM). */
  rewrite: boolean;
}

/**
 * Whether a table's share of dead rows from this run is worth rewriting it for. Without
 * statistics nothing is: a tidy is always safe, a rewrite of a table that lost one row is not.
 */
export function shouldRewrite(t: Pick<TableChange, "changed" | "rows" | "bytes" | "hnsw">): boolean {
  if (t.changed === null || t.changed <= 0) return false;
  const share = t.changed / (t.rows + t.changed);
  if (t.hnsw) return share >= REWRITE_MIN_SHARE && t.rows <= HNSW_REWRITE_MAX_ROWS;
  return share >= REWRITE_MIN_SHARE || share * t.bytes >= REWRITE_MIN_BYTES;
}

/** A query on the raw PGlite handle, inside Pg.exclusive. */
type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/**
 * Run `work` under the database gate (Pg.exclusive), so no other request's query can land
 * between a failure and its ROLLBACK and hit an aborted connection. On any failure — the VACUUM
 * itself or a measuring query around it — roll back and prove the shared connection still
 * answers before reporting the error.
 */
async function guarded<T>(db: Pg, work: (q: Query) => Promise<T>): Promise<T> {
  return db.exclusive(async (raw: PGlite) => {
    const q: Query = (sql, params) => raw.query(sql, params);
    try {
      return await work(q);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Harmless when no transaction is open (Postgres only warns).
      await q("ROLLBACK").catch(() => undefined);
      try {
        await q("SELECT 1");
      } catch {
        throw new BackupError(
          "internal",
          `Compacting the database failed (${message}) and the database stopped answering. Quit and reopen RanknestAI.`,
        );
      }
      throw new BackupError("internal", `Compacting the database failed: ${message}. Nothing was lost.`);
    }
  });
}

function pgdataDir(): string {
  return path.join(dataDir(), "pgdata");
}

function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/* ───────────────────────────── which tables a cleanup changed ───────────────────────────── */

/**
 * Per public table, how many rows have ever been updated or deleted (pg_stat_user_tables), or
 * null when the statistics can't be read. PGlite's single backend only publishes its counters
 * when a transaction ends with a flush pending, so ask for one first.
 */
export async function tableChanges(db: Pg): Promise<Map<string, number> | null> {
  try {
    await db.query("SELECT pg_stat_force_next_flush()");
    const { rows } = await db.query<{ name: string; n: number | string }>(
      "SELECT relname AS name, (n_tup_upd + n_tup_del)::bigint AS n FROM pg_stat_user_tables WHERE schemaname = 'public'",
    );
    return new Map(rows.map((r) => [r.name, Number(r.n)]));
  } catch {
    return null;
  }
}

/**
 * The tables a cleanup of these targets changed, each with what the compaction will do to it:
 * every table the targets can touch whose update/delete counter moved between `before` and now,
 * rewritten when shouldRewrite says the share is material and tidied otherwise. Without
 * statistics (either snapshot null) every table the targets can touch is tidied — never a
 * surprise rewrite.
 *
 * The share is counted against the table's exact row count, not pg_stat's n_live_tup: PGlite
 * loses its statistics whenever the app is closed without a clean shutdown (every quit that
 * kills the server), and the user snapshot opened with n_live_tup = 0 for every table.
 */
export async function planCompaction(
  db: Pg,
  targets: CleanupTargetId[],
  before: Map<string, number> | null,
): Promise<TableChange[]> {
  const patterns = [...new Set(targets)].flatMap((t) => CLEANUP_TARGET_TABLES[t] ?? []);
  if (!patterns.length) return [];
  const candidates = (await publicTables(db)).filter((name) => patterns.some((re) => re.test(name)));
  const after = before ? await tableChanges(db) : null;
  const changedOf = (name: string): number | null => (before && after ? (after.get(name) ?? 0) - (before.get(name) ?? 0) : null);
  const moved = before && after ? candidates.filter((name) => (changedOf(name) ?? 0) > 0) : candidates;
  if (!moved.length) return [];
  const hnsw = await hnswTables(db);
  const out: TableChange[] = [];
  for (const name of moved) {
    const { rows } = await db.query<{ n: number | string; bytes: number | string }>(
      `SELECT count(*)::bigint AS n, pg_total_relation_size(to_regclass($1))::bigint AS bytes FROM ${ident(name)}`,
      [ident(name)],
    );
    const t = { name, changed: changedOf(name), rows: Number(rows[0]?.n ?? 0), bytes: Number(rows[0]?.bytes ?? 0), hnsw: hnsw.has(name) };
    out.push({ ...t, rewrite: shouldRewrite(t) });
  }
  return out;
}

/** The names planCompaction would compact, rewritten or tidied. */
export async function touchedTables(db: Pg, targets: CleanupTargetId[], before: Map<string, number> | null): Promise<string[]> {
  return (await planCompaction(db, targets, before)).map((t) => t.name);
}

const PUBLIC_TABLES_SQL =
  "SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1";

async function publicTables(db: Pg): Promise<string[]> {
  return (await db.query<{ name: string }>(PUBLIC_TABLES_SQL)).rows.map((r) => r.name);
}

/** Public tables with an HNSW index — read from pg_indexes, so a new one is covered without a list here. */
async function hnswTables(db: Pg | Query): Promise<Set<string>> {
  const sql = "SELECT DISTINCT tablename AS name FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '% USING hnsw %'";
  const res = typeof db === "function" ? await db<{ name: string }>(sql) : await db.query<{ name: string }>(sql);
  return new Set(res.rows.map((r) => r.name));
}

async function relationBytes(q: Query, tables: string[]): Promise<number> {
  if (!tables.length) return 0;
  const { rows } = await q<{ bytes: number | string | null }>(
    "SELECT COALESCE(sum(pg_total_relation_size(to_regclass(quote_ident(t)))), 0)::bigint AS bytes FROM unnest($1::text[]) AS t",
    [tables],
  );
  return Number(rows[0]?.bytes ?? 0);
}

/* ───────────────────────────── compaction ───────────────────────────── */

/**
 * After a cleanup: rewrite the tables planCompaction marked for it, so the space their deleted
 * rows held goes back to the disk, and tidy the rest with a plain VACUUM. A bare table name
 * means "rewrite it". Never throws — the cleanup's deletions already happened, so a compaction
 * that can't run (the database busy or failing) is reported in `skipped` instead of turning a
 * successful cleanup into an error; without room for the rewrites, they are tidied instead and
 * `note` says why.
 */
export async function compactTables(input: (string | TableChange)[]): Promise<CompactOutcome> {
  const dir = pgdataDir();
  const beforeBytes = (await treeSize(dir)).bytes;
  const named = input.map((t) => (typeof t === "string" ? t : t.name));
  const base: CompactOutcome = { mode: "vacuum", beforeBytes, afterBytes: beforeBytes, tables: [] };
  const db = await pg();
  if (!db) return { ...base, skipped: "The database isn't available right now." };
  if (!named.length) return { ...base, skipped: "No table needed it." };
  const free = freeBytes(dir);
  try {
    const done = await guarded(db, async (q) => {
      const hnsw = await hnswTables(q);
      const plan = input.map((t) =>
        typeof t === "string" ? { name: t, hnsw: hnsw.has(t), rewrite: true } : { name: t.name, hnsw: t.hnsw || hnsw.has(t.name), rewrite: t.rewrite },
      );
      let rewrite = plan.filter((t) => t.rewrite);
      let tidy = plan.filter((t) => !t.rewrite);
      const before = await relationBytes(q, rewrite.map((t) => t.name));
      let note: string | undefined;
      // VACUUM FULL writes a complete new copy of each table (and its indexes) before dropping
      // the old. Without room for that, tidying still makes the space reusable.
      if (rewrite.length && free !== null && free < before) {
        note = `Giving the space back to your disk needs up to ${formatBytes(before)} free while the cleaned tables are rewritten, and this disk has ${formatBytes(free)}, so the space was kept for reuse inside the database instead.`;
        tidy = plan;
        rewrite = [];
      }
      for (const t of tidy) await q(`VACUUM (ANALYZE${t.hnsw ? ", INDEX_CLEANUP OFF" : ""}) ${ident(t.name)}`);
      let pausedMs = 0;
      for (const t of rewrite) {
        const started = Date.now();
        await q(`VACUUM (FULL, ANALYZE) ${ident(t.name)}`);
        if (t.hnsw) pausedMs += Date.now() - started;
      }
      if (rewrite.length) await q("CHECKPOINT");
      return {
        rewrite: rewrite.map((t) => t.name),
        tidy: tidy.map((t) => t.name),
        rebuilt: rewrite.filter((t) => t.hnsw).map((t) => t.name),
        pausedMs,
        note,
        before: rewrite.length ? before : 0,
        after: rewrite.length ? await relationBytes(q, rewrite.map((t) => t.name)) : 0,
      };
    });
    const afterBytes = (await treeSize(dir)).bytes;
    const out: CompactOutcome = { ...base, afterBytes, tables: done.rewrite };
    if (done.rewrite.length) Object.assign(out, { tablesBeforeBytes: done.before, tablesAfterBytes: done.after });
    if (done.tidy.length) out.tidied = done.tidy;
    if (done.rebuilt.length) Object.assign(out, { rebuilt: done.rebuilt, pausedMs: done.pausedMs });
    if (done.note) out.note = done.note;
    return out;
  } catch (err) {
    const afterBytes = (await treeSize(dir).catch(() => ({ bytes: beforeBytes }))).bytes;
    return { ...base, afterBytes, skipped: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * "Reclaim disk space": VACUUM FULL of the whole database, then ANALYZE (a rewritten table has
 * no planner statistics) and a CHECKPOINT so the files on disk — and the "after" figure —
 * reflect the result. Throws disk_full when there isn't room for the rewrite.
 */
export async function compactDatabase(): Promise<CompactOutcome> {
  const db = await pg();
  if (!db) throw new BackupError("internal", "The database isn't available right now, so it was not compacted.");
  const dir = pgdataDir();
  const beforeBytes = (await treeSize(dir)).bytes;
  const free = freeBytes(dir);
  if (free !== null && free < beforeBytes) {
    throw new BackupError(
      "disk_full",
      `Reclaiming disk space needs up to ${formatBytes(beforeBytes)} free while it rewrites the database, and this disk has ${formatBytes(free)}. Free some space first.`,
    );
  }
  // The table totals let the page tell "smaller on disk" from "freed inside, but the write-ahead
  // log grew". No `tables` in the result: every table was rewritten.
  const sizes = await guarded(db, async (q) => {
    const tables = (await q<{ name: string }>(PUBLIC_TABLES_SQL)).rows.map((r) => r.name);
    const before = await relationBytes(q, tables);
    for (const sql of ["VACUUM FULL", "ANALYZE", "CHECKPOINT"]) await q(sql);
    return { before, after: await relationBytes(q, tables) };
  });
  const afterBytes = (await treeSize(dir)).bytes;
  return { mode: "full", beforeBytes, afterBytes, tablesBeforeBytes: sizes.before, tablesAfterBytes: sizes.after };
}
