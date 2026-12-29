/**
 * Local write-ahead buffer for run history, backed by node:sqlite.
 *
 * The primary store is the embedded Postgres (PGlite), but it can be slow to open or
 * flat-out unavailable on first boot. Losing a run the user just paid API credits for
 * would be unacceptable, so every write lands here first when Postgres isn't ready and
 * lib/history/store flushes the buffer on the next successful connection.
 *
 * The reads below are also what makes history work *at all* before Postgres comes up —
 * listing/detail merge buffered rows with persisted ones.
 *
 * It lives in SEOFY_DATA_DIR, NOT `process.cwd()/.data`.
 *
 * cwd is the folder the app's code is in. Writing there can fail (it need not be writable), and
 * the file is lost when that folder is replaced by a newer version, which defeats the point of a
 * write-ahead log.
 *
 * `os.tmpdir()` is the fallback for a stray process with no data dir configured — still
 * writable, still outside the app's folder.
 *
 * Server-only.
 */

import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { HistoryTool, PendingHistoryRow } from "./types";

const store = globalThis as typeof globalThis & { __seofyBuf?: DatabaseSync };

/** Open (once per process) and make sure the table exists. */
function db(): DatabaseSync {
  if (store.__seofyBuf) return store.__seofyBuf;

  const dir = path.join(process.env.SEOFY_DATA_DIR || os.tmpdir(), ".data");
  fs.mkdirSync(dir, { recursive: true });
  const handle = new DatabaseSync(path.join(dir, "seofy.db"));
  handle.exec(`
    CREATE TABLE IF NOT EXISTS history_pending (
      id TEXT PRIMARY KEY, tool TEXT NOT NULL, query TEXT NOT NULL,
      engine TEXT, location TEXT, language TEXT, title TEXT, subtitle TEXT,
      data TEXT NOT NULL, created_at TEXT NOT NULL, dedupe INTEGER NOT NULL DEFAULT 1,
      scope TEXT NOT NULL DEFAULT '', meta TEXT
    );
  `);
  // Buffers created before Brains were split per property lack the column.
  try {
    handle.exec("ALTER TABLE history_pending ADD COLUMN scope TEXT NOT NULL DEFAULT ''");
  } catch {
    // already there
  }
  // …and buffers created before runs carried a list summary (history.meta) lack this one.
  try {
    handle.exec("ALTER TABLE history_pending ADD COLUMN meta TEXT");
  } catch {
    // already there
  }
  store.__seofyBuf = handle;
  return handle;
}

type SqliteRow = Record<string, unknown>;

const toRow = (row: SqliteRow): PendingHistoryRow => ({
  id: String(row.id),
  tool: String(row.tool) as HistoryTool,
  query: String(row.query),
  engine: (row.engine as string | null) ?? null,
  location: (row.location as string | null) ?? null,
  language: (row.language as string | null) ?? null,
  title: (row.title as string | null) ?? null,
  subtitle: (row.subtitle as string | null) ?? null,
  data: String(row.data),
  createdAt: String(row.created_at),
  dedupe: Number(row.dedupe) !== 0,
  scope: typeof row.scope === "string" ? row.scope : "",
  meta: typeof row.meta === "string" ? row.meta : null,
});

export function bufferInsert(row: PendingHistoryRow): void {
  const handle = db();
  if (row.dedupe) {
    handle
      .prepare(
        "DELETE FROM history_pending WHERE tool=? AND query=? AND IFNULL(engine,'')=? AND IFNULL(location,'')=? AND IFNULL(language,'')=? AND IFNULL(scope,'')=?",
      )
      .run(row.tool, row.query, row.engine ?? "", row.location ?? "", row.language ?? "", row.scope ?? "");
  }
  handle
    .prepare(
      `INSERT OR REPLACE INTO history_pending (id,tool,query,engine,location,language,title,subtitle,data,created_at,dedupe,scope,meta)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      row.id,
      row.tool,
      row.query,
      row.engine,
      row.location,
      row.language,
      row.title,
      row.subtitle,
      row.data,
      row.createdAt,
      row.dedupe ? 1 : 0,
      row.scope ?? "",
      row.meta ?? null,
    );
}

export function bufferList(tool?: HistoryTool): PendingHistoryRow[] {
  const rows = tool
    ? db()
        .prepare("SELECT * FROM history_pending WHERE tool=? ORDER BY created_at DESC")
        .all(tool)
    : db().prepare("SELECT * FROM history_pending ORDER BY created_at DESC").all();
  return (rows as SqliteRow[]).map(toRow);
}

/**
 * Buffered rows of one tool WITHOUT `data` (returned as "null"), newest first — for lists that
 * read only the summary columns. A buffered audit holds its whole report in `data`, and a list
 * has no use for megabytes of it.
 */
export function bufferListLight(tool: HistoryTool): PendingHistoryRow[] {
  const rows = db()
    .prepare(
      `SELECT id, tool, query, engine, location, language, title, subtitle, 'null' AS data, created_at, dedupe, scope, meta
         FROM history_pending WHERE tool=? ORDER BY created_at DESC`,
    )
    .all(tool);
  return (rows as SqliteRow[]).map(toRow);
}

export function bufferGet(id: string): PendingHistoryRow | null {
  const row = db().prepare("SELECT * FROM history_pending WHERE id=?").get(id);
  return row ? toRow(row as SqliteRow) : null;
}

export function bufferFind(
  tool: HistoryTool,
  query: string,
  engine?: string | null,
  /** Only a row filed under this Brain; omit for any. */
  scope?: string,
): PendingHistoryRow | null {
  const row =
    scope === undefined
      ? db()
          .prepare(
            "SELECT * FROM history_pending WHERE tool=? AND query=? AND IFNULL(engine,'')=? ORDER BY created_at DESC LIMIT 1",
          )
          .get(tool, query, engine ?? "")
      : db()
          .prepare(
            "SELECT * FROM history_pending WHERE tool=? AND query=? AND IFNULL(engine,'')=? AND IFNULL(scope,'')=? ORDER BY created_at DESC LIMIT 1",
          )
          .get(tool, query, engine ?? "", scope);
  return row ? toRow(row as SqliteRow) : null;
}

export function bufferDelete(id: string): void {
  db().prepare("DELETE FROM history_pending WHERE id=?").run(id);
}

export function bufferClear(tool?: HistoryTool): number {
  const result = tool
    ? db().prepare("DELETE FROM history_pending WHERE tool=?").run(tool)
    : db().prepare("DELETE FROM history_pending").run();
  return Number(result.changes ?? 0);
}

export function bufferCount(tool?: HistoryTool): number {
  const row = tool
    ? db().prepare("SELECT COUNT(*) AS n FROM history_pending WHERE tool=?").get(tool)
    : db().prepare("SELECT COUNT(*) AS n FROM history_pending").get();
  return Number((row as { n?: number } | undefined)?.n ?? 0);
}

/**
 * Flush the buffer oldest-first through `write`, deleting each row only once it lands.
 * Stops at the first failure so ordering is preserved and nothing is lost — the
 * remaining rows are retried on the next flush.
 */
export async function bufferDrain(
  write: (row: PendingHistoryRow) => Promise<void>,
): Promise<number> {
  let flushed = 0;
  const rows = (
    db().prepare("SELECT * FROM history_pending ORDER BY created_at ASC").all() as SqliteRow[]
  ).map(toRow);

  for (const row of rows) {
    try {
      await write(row);
      bufferDelete(row.id);
      flushed++;
    } catch {
      break;
    }
  }
  return flushed;
}
