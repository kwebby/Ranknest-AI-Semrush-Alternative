/**
 * Rebuild a complete database from a backup's table exports, in a staging folder, while the
 * app keeps running on its own database. The launcher swaps the staged `pgdata` in while
 * the server is stopped (scripts/launcher/restore-swap.cjs); nothing here touches the live data.
 *
 * Order matters, and each step is there for a measured reason:
 *   1. A SECOND PGlite on a fresh folder runs the app's own migrate(), plus the schemas other
 *      modules create lazily (il_runs), so the staged database has exactly this version's
 *      tables, defaults, constraints and indexes. A table the backup has but this schema does
 *      not (the brain_*_pre_scope safety copies) is created from the column types in the
 *      manifest.
 *   2. TRUNCATE every table the backup covers: migrate() and first use seed rows (templates)
 *      that the backup's own rows replace.
 *   3. Drop every index that does not back a constraint, load, then recreate them. Loading
 *      row by row into indexed tables took 36 s on a 108 MB member database; building the
 *      indexes once afterwards takes 12 s in total, 8 s of it the kb_chunks HNSW index.
 *   4. `session_replication_role = replica` switches off FK triggers, so tables load in any
 *      order; `maintenance_work_mem` lets the HNSW build stay in memory.
 *   5. Every serial sequence is moved past its column's highest value, or the next insert
 *      would collide with a restored row.
 *   6. THIS machine's Google sign-in (gsc_store `tokens.json`) is copied into the staged
 *      database: backups never carry one, and Search Console should stay connected.
 *   7. Every table's row count is compared with the manifest before the folder is trusted.
 *   8. Then the backup's saved Search Console site list is kept only if it's this machine's
 *      sign-in's (lib/gsc/store keepSitesOfThisSignIn). Otherwise it's emptied, so another Google
 *      account's sites never stand in for this one's while Google can't be reached. After step 7,
 *      because it can add a row the manifest doesn't count.
 *
 * Each table is loaded in blocks of at most LOAD_BLOCK_BYTES, one `COPY … FROM '/dev/blob'` per
 * block, all inside the one transaction. PGlite reads a COPY's blob into one ArrayBuffer, which
 * some runtimes cannot allocate from 2047 MiB, and a whole-table buffer would hold several
 * copies of the table at once. Blocks are cut at raw newline bytes: in Postgres' text COPY
 * format a newline inside a value is always written as the two characters `\n`, and no UTF-8
 * multi-byte sequence contains the byte 0x0A, so every 0x0A ends a row.
 *
 * Server-only.
 */

import fsp from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { openDatabaseAt, pg } from "@/lib/db/pg";
import { keepSitesOfThisSignIn } from "@/lib/gsc/store";
import { ensureIlSchema } from "@/lib/internal-links/store";
import { breathe, type ArchiveReader } from "./archive";
import { listTables, quoteIdent, TABLE_NAME_RE } from "./dbExport";
import { BackupError } from "./jobs";
import { GOOGLE_TOKENS_KEY, type BackupManifest } from "./types";

/** A `format_type()` string we are willing to paste into CREATE TABLE. */
const TYPE_RE = /^[A-Za-z_][A-Za-z0-9_ ]*(\(\s*\d+(\s*,\s*\d+)?\s*\))?[A-Za-z ]*(\[\])*$/;
/** Text loaded per COPY; a block ends at the first row end past this size. */
const LOAD_BLOCK_BYTES = 64 * 1024 * 1024;
/**
 * A block is cut only at a row end, so one row longer than this cannot be loaded: PGlite's
 * ArrayBuffer for the blob fails from 2047 MiB in some runtimes.
 */
const MAX_BLOCK_BYTES = 2000 * 1024 * 1024;

/** Test hook: a smaller block size forces several COPYs per table. Never set in the app. */
function blockBytes(): number {
  const v = (globalThis as { __rnBackupTestLoadBlockBytes?: number }).__rnBackupTestLoadBlockBytes;
  return typeof v === "number" && v > 0 ? v : LOAD_BLOCK_BYTES;
}

export interface StagedDbResult {
  tables: { name: string; rows: number }[];
  rows: number;
  googleCarried: boolean;
}

function incompatible(detail: string): BackupError {
  return new BackupError("incompatible", `This backup's database does not fit this version of RanknestAI (${detail}).`);
}

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupError("canceled", "Canceled.");
}

/**
 * Build `dir` (must not exist, or be empty) from the archive. `onProgress(pct, text)` reports
 * 0–100 within this step.
 */
export async function buildStagedDatabase(opts: {
  reader: ArchiveReader;
  manifest: BackupManifest;
  dir: string;
  signal?: AbortSignal;
  onProgress?: (pct: number, text: string) => void;
}): Promise<StagedDbResult> {
  const { reader, manifest, dir, signal } = opts;
  const progress = opts.onProgress ?? (() => undefined);
  const tables = manifest.db?.tables ?? [];
  for (const t of tables) {
    if (!TABLE_NAME_RE.test(t.name)) throw incompatible(`unexpected table name`);
    if (!reader.get(t.file) || t.file !== `db/${t.name}.tsv`) {
      throw new BackupError("corrupt", `This backup file is damaged or incomplete (the ${t.name} table is missing).`);
    }
  }

  await fsp.rm(dir, { recursive: true, force: true });
  progress(0, "Preparing an empty database…");
  const staged = await openDatabaseAt(dir);
  try {
    await ensureIlSchema(staged.handle);
    abortIfNeeded(signal);

    const raw = staged.raw;
    const existing = new Map((await listTables(raw)).map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
    const generated = await generatedColumns(raw);

    // Tables this schema does not create (older safety copies) come from the manifest's types.
    for (const t of tables) {
      if (existing.has(t.name)) continue;
      if (!t.columns.length) throw incompatible(`${t.name} has no columns`);
      const defs = t.columns.map((c) => {
        if (!TYPE_RE.test(c.type)) throw incompatible(`${t.name}.${c.name} has an unexpected type`);
        return `${quoteIdent(c.name)} ${c.type}`;
      });
      await raw.query(`CREATE TABLE ${quoteIdent(t.name)} (${defs.join(", ")})`);
      existing.set(t.name, new Set(t.columns.map((c) => c.name)));
    }
    // Every backup column must exist here as an ordinary column. Columns this version added
    // since the backup was made are fine: they take their defaults.
    for (const t of tables) {
      const cols = existing.get(t.name)!;
      for (const c of t.columns) {
        if (!cols.has(c.name) || generated.has(`${t.name}.${c.name}`)) throw incompatible(`${t.name}.${c.name} is missing`);
      }
    }

    const totalBytes = tables.reduce((n, t) => n + (t.rows > 0 ? t.bytes : 0), 0) || 1;
    let doneBytes = 0;
    const names = tables.map((t) => t.name);

    await raw.query("BEGIN");
    let committed = false;
    try {
      await raw.query("SET LOCAL session_replication_role = replica");
      await raw.query("SET LOCAL maintenance_work_mem = '256MB'");
      if (names.length) await raw.query(`TRUNCATE ${names.map(quoteIdent).join(", ")} CASCADE`);

      const { rows: indexes } = await raw.query<{ name: string; def: string }>(
        `SELECT ic.relname AS name, pg_get_indexdef(ix.indexrelid) AS def
           FROM pg_index ix
           JOIN pg_class ic ON ic.oid = ix.indexrelid
           JOIN pg_class t ON t.oid = ix.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = 'public' AND t.relname = ANY($1::text[])
            AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = ix.indexrelid)`,
        [names],
      );
      for (const ix of indexes) await raw.query(`DROP INDEX ${quoteIdent(ix.name)}`);

      for (const t of tables) {
        // PGlite work never reaches the event loop on its own: let job polls and Cancel in.
        await breathe();
        abortIfNeeded(signal);
        if (t.rows <= 0) continue;
        progress(Math.round((doneBytes / totalBytes) * 70), "Loading your data…");
        const entry = reader.get(t.file)!;
        const copy = `COPY ${quoteIdent(t.name)} (${t.columns.map((c) => quoteIdent(c.name)).join(", ")}) FROM '/dev/blob'`;
        for await (const block of rowBlocks(reader.chunks(entry, signal), blockBytes(), t.name)) {
          abortIfNeeded(signal);
          try {
            await raw.query(copy, [], { blob: new Blob([block as Uint8Array<ArrayBuffer>]) });
          } catch (err) {
            throw new BackupError("corrupt", `The ${t.name} table in this backup could not be loaded: ${(err as Error).message}`);
          }
          doneBytes += block.length;
          progress(Math.round((Math.min(doneBytes, totalBytes) / totalBytes) * 70), "Loading your data…");
          // Between blocks too: one table can take minutes to load.
          await breathe();
        }
      }

      progress(72, "Rebuilding search indexes…");
      let built = 0;
      for (const ix of indexes) {
        await breathe();
        abortIfNeeded(signal);
        await raw.query(ix.def);
        built++;
        progress(72 + Math.round((built / Math.max(1, indexes.length)) * 20), "Rebuilding search indexes…");
      }

      await advanceSequences(raw);
      await raw.query("COMMIT");
      committed = true;
    } finally {
      if (!committed) await raw.query("ROLLBACK").catch(() => undefined);
    }

    progress(93, "Keeping this computer's Google sign-in…");
    const googleCarried = await carryGoogleSignIn(raw);

    progress(95, "Checking the restored database…");
    const counted: { name: string; rows: number }[] = [];
    let rows = 0;
    for (const t of tables) {
      await breathe();
      // The carried sign-in row is this machine's, not the backup's.
      const res =
        t.name === "gsc_store"
          ? await raw.query<{ n: number }>("SELECT count(*)::int AS n FROM gsc_store WHERE key <> $1", [GOOGLE_TOKENS_KEY])
          : await raw.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${quoteIdent(t.name)}`);
      const n = res.rows[0]?.n ?? 0;
      if (n !== t.rows) {
        throw new BackupError("corrupt", `This backup file is damaged or incomplete (${t.name} has ${n} rows, expected ${t.rows}).`);
      }
      counted.push({ name: t.name, rows: n });
      rows += n;
    }

    await keepSitesOfThisSignIn(raw);

    await raw.query("ANALYZE");
    await raw.query("CHECKPOINT");
    progress(100, "Database ready.");
    return { tables: counted, rows, googleCarried };
  } finally {
    await staged.close().catch(() => undefined);
  }
}

async function generatedColumns(raw: PGlite): Promise<Set<string>> {
  const { rows } = await raw.query<{ t: string; c: string }>(
    `SELECT c.relname AS t, a.attname AS c FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated <> ''`,
  );
  return new Set(rows.map((r) => `${r.t}.${r.c}`));
}

/** Move every sequence owned by a column in `public` past that column's highest value. */
async function advanceSequences(raw: PGlite): Promise<void> {
  const { rows } = await raw.query<{ seq: string; tbl: string; col: string }>(
    `SELECT s.relname AS seq, t.relname AS tbl, a.attname AS col
       FROM pg_class s
       JOIN pg_namespace n ON n.oid = s.relnamespace
       JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
       JOIN pg_class t ON t.oid = d.refobjid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE s.relkind = 'S' AND n.nspname = 'public' AND d.deptype IN ('a', 'i')`,
  );
  for (const r of rows) {
    await breathe();
    await raw.query(
      `SELECT setval($1::regclass, COALESCE((SELECT max(${quoteIdent(r.col)}) FROM ${quoteIdent(r.tbl)}), 0) + 1, false)`,
      [quoteIdent(r.seq)],
    );
  }
}

/**
 * Replace whatever Google sign-in the staged database has with this machine's. Returns true
 * when one was carried. The value is copied as-is and never logged.
 */
async function carryGoogleSignIn(raw: PGlite): Promise<boolean> {
  await raw.query("DELETE FROM gsc_store WHERE key = $1", [GOOGLE_TOKENS_KEY]);
  const live = await pg();
  if (!live) return false;
  let row: { v: string; u: string } | undefined;
  try {
    const res = await live.query<{ v: string; u: string }>(
      "SELECT value::text AS v, updated_at::text AS u FROM gsc_store WHERE key = $1",
      [GOOGLE_TOKENS_KEY],
    );
    row = res.rows[0];
  } catch {
    return false;
  }
  if (!row) return false;
  await raw.query("INSERT INTO gsc_store (key, value, updated_at) VALUES ($1, $2::jsonb, $3::timestamptz)", [
    GOOGLE_TOKENS_KEY,
    row.v,
    row.u,
  ]);
  return true;
}

/**
 * Re-cut a table export's byte stream into blocks of whole rows: each block ends at the last
 * row end (0x0A) in the chunk that took it past `target`. See the header for why a raw 0x0A is
 * always a row end. A final block without a trailing newline is passed on as is, so COPY
 * reports a damaged export instead of it being dropped here.
 */
export async function* rowBlocks(chunks: AsyncIterable<Buffer>, target: number, table: string): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    if (!chunk.length) continue;
    parts.push(chunk);
    size += chunk.length;
    if (size < target) continue;
    const nl = chunk.lastIndexOf(0x0a);
    if (nl < 0) {
      if (size > MAX_BLOCK_BYTES) throw incompatible(`one row of ${table} is too large to load`);
      continue;
    }
    const tail = chunk.length - nl - 1;
    parts[parts.length - 1] = chunk.subarray(0, nl + 1);
    yield Buffer.concat(parts, size - tail);
    parts = tail ? [chunk.subarray(nl + 1)] : [];
    size = tail;
  }
  if (size) yield Buffer.concat(parts, size);
}
