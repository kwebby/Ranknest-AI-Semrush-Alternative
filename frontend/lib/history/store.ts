/**
 * Run history — the durable record of every tool run and saved chat.
 *
 * Two tiers: the embedded Postgres (`history` table) is the store of record, and the
 * node:sqlite buffer in ./buffer catches writes while Postgres is down. Every read
 * merges both so the user never notices which tier a row is in, and every entry point
 * goes through `db()`, which opportunistically flushes the buffer first.
 *
 * Nothing here throws on a Postgres failure: `pg()` returns null when unreachable and
 * each query is individually guarded, because losing history must never break the page
 * that produced it.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { pg, type Pg } from "@/lib/db/pg";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import {
  bufferClear,
  bufferCount,
  bufferDelete,
  bufferDrain,
  bufferFind,
  bufferGet,
  bufferInsert,
  bufferList,
} from "./buffer";
import type {
  HistoryDetail,
  HistoryItem,
  HistoryStatus,
  HistoryTool,
  PendingHistoryRow,
  SaveHistoryInput,
} from "./types";

/** Columns for list queries — never SELECT * here, `data` payloads can be megabytes. */
const LIST_COLUMNS =
  "id, tool, query, engine, location, language, title, subtitle, created_at, scope, meta";

type PgRow = Record<string, unknown>;

function toItem(row: PgRow): HistoryItem {
  const createdAt = row.created_at;
  return {
    id: String(row.id),
    tool: row.tool as HistoryTool,
    query: String(row.query),
    engine: (row.engine as string | null) ?? null,
    location: (row.location as string | null) ?? null,
    language: (row.language as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    subtitle: (row.subtitle as string | null) ?? null,
    createdAt: createdAt instanceof Date ? createdAt.toISOString() : String(createdAt),
    scope: typeof row.scope === "string" ? row.scope : "",
    meta: row.meta && typeof row.meta === "object" ? (row.meta as Record<string, unknown>) : null,
  };
}

/** A buffered row's meta is a JSON string; anything unreadable is simply no summary. */
function parseMeta(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A buffered row as a list item (the sqlite mirror already stores camelCase dates). */
function pendingToItem(row: PendingHistoryRow): HistoryItem {
  return {
    id: row.id,
    tool: row.tool,
    query: row.query,
    engine: row.engine,
    location: row.location,
    language: row.language,
    title: row.title,
    subtitle: row.subtitle,
    createdAt: row.createdAt,
    scope: row.scope ?? "",
    meta: parseMeta(row.meta),
  };
}

/** Buffered rows keep `data` as a JSON string; parse it lazily on read. */
function pendingToDetail(row: PendingHistoryRow): HistoryDetail {
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    data = null;
  }
  return { ...pendingToItem(row), data };
}

/**
 * Save a row and, with `dedupe`, remove the earlier ones it replaces: both or neither, so the earlier
 * one is never lost for one that couldn't be saved. Returns the ids of the ones it replaced.
 */
async function insert(client: Pg, row: PendingHistoryRow): Promise<string[]> {
  const conn = await client.connect();
  try {
    await conn.query("BEGIN");
    try {
      let replaced: string[] = [];
      if (row.dedupe) {
        // The same lookup run for two sites is two runs — one per Brain — not one replacing the other.
        // A row saved before runs had a site (scope NULL, until lib/brain/migrate gives it one) could be
        // any site's, so no save replaces it: `scope=` never matches NULL.
        const { rows } = await conn.query<{ id: string }>(
          "DELETE FROM history WHERE tool=$1 AND query=$2 AND COALESCE(engine,'')=$3 AND COALESCE(location,'')=$4 AND COALESCE(language,'')=$5 AND scope=$6 RETURNING id",
          [row.tool, row.query, row.engine ?? "", row.location ?? "", row.language ?? "", row.scope ?? ""],
        );
        replaced = rows.map((r) => r.id).filter((id) => id !== row.id);
      }
      await conn.query(
        `INSERT INTO history (id, tool, query, engine, location, language, title, subtitle, data, created_at, scope, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb) ON CONFLICT (id) DO NOTHING`,
        [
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
          row.scope ?? "",
          row.meta ?? null,
        ],
      );
      await conn.query("COMMIT");
      return replaced;
    } catch (err) {
      await conn.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  } finally {
    conn.release();
  }
}

/**
 * The Postgres client, flushing any buffered rows first. Returns null when Postgres is
 * unavailable — every caller below treats that as "buffer-only mode".
 */
async function db(): Promise<Pg | null> {
  const client = await pg();
  if (client && bufferCount() > 0) {
    const replaced: string[] = [];
    await bufferDrain(async (row) => {
      replaced.push(...(await insert(client, row)));
    }).catch(() => {});
    tellBrainRemoved(replaced);
  }
  return client;
}

/**
 * The same handle for modules that query `history` themselves (lib/audit/runs): Postgres with
 * the write buffer flushed into it first, or null in buffer-only mode.
 */
export async function historyDb(): Promise<Pg | null> {
  return db();
}

/**
 * Persist a run. Writes straight to Postgres when it's up, otherwise to the local
 * buffer; either way the returned id is stable and immediately usable in a URL.
 */
export async function saveHistory(input: SaveHistoryInput): Promise<string> {
  // The Brain it belongs to: explicit from the caller, else the property selected in the app
  // when this request was made. Outside a request there is no cookie — General.
  // brainScopeOf is idempotent on a scope, so a caller may pass a scope or a raw property.
  const scope = input.scope != null ? brainScopeOf(input.scope) : await activeScope().catch(() => "");
  const row: PendingHistoryRow = {
    id: randomUUID(),
    tool: input.tool,
    query: input.query,
    engine: input.engine ?? null,
    location: input.location ?? null,
    language: input.language ?? null,
    title: input.title ?? null,
    subtitle: input.subtitle ?? null,
    data: JSON.stringify(input.data ?? null),
    createdAt: new Date().toISOString(),
    dedupe: input.dedupe !== false,
    scope,
    meta: input.meta ? JSON.stringify(input.meta) : null,
  };

  const auto = input.trigger === "auto";
  const client = await db();
  if (client) {
    try {
      const replaced = await insert(client, row);
      if (auto) markHandledByBrain(row.id);
      else scheduleBrainIngest(row, input.data);
      tellBrainRemoved(replaced);
      return row.id;
    } catch {
      // fall through to the buffer
    }
  }
  bufferInsert(row);
  if (auto) markHandledByBrain(row.id);
  else scheduleBrainIngest(row, input.data);
  return row.id;
}

/**
 * An automatic run is saved but not remembered as a visit: mark it handled so the Brain's
 * backfill does not offer it later either. Deferred and dynamic for the same reasons as
 * scheduleBrainIngest below.
 */
function markHandledByBrain(id: string): void {
  setTimeout(() => {
    import("@/lib/brain/store")
      // The second key tells a later re-extraction pass (lib/brain/backfill) to leave it out too.
      .then(({ markIngested }) => markIngested([`history:${id}`, `auto:history:${id}`]))
      .catch(() => {});
  }, 0);
}

/**
 * Fold a saved run into the Brain, after the save has returned.
 *
 * The import is dynamic and deferred on purpose: the brain's backfill imports this module, so
 * a static import would be circular, and a tool's save path must stay exactly as fast as it
 * was — ingestion is queued behind a timer and every failure is swallowed.
 */
function scheduleBrainIngest(row: PendingHistoryRow, data: unknown): void {
  setTimeout(() => {
    import("@/lib/brain/ingest")
      .then(({ ingestHistoryRow }) =>
        ingestHistoryRow({
          id: row.id,
          tool: row.tool,
          query: row.query,
          engine: row.engine,
          location: row.location,
          language: row.language,
          title: row.title,
          subtitle: row.subtitle,
          createdAt: row.createdAt,
          scope: row.scope,
          data: data ?? null,
        }),
      )
      .catch(() => {});
  }, 0);
}

/**
 * Tell the Brain which results made room for newer ones, so no item keeps the text of one that's gone
 * while others it was made from are left. Nothing is forgotten (lib/brain/result-removed). Deferred
 * and dynamic for the same reasons as scheduleBrainIngest.
 */
function tellBrainRemoved(ids: string[]): void {
  if (!ids.length) return;
  setTimeout(() => {
    import("@/lib/brain/result-removed").then(({ resultsTrimmed }) => resultsTrimmed(ids)).catch(() => {});
  }, 0);
}

/** lib/geo/mentions/types hasContent, on a saved report's row. */
const AIVIS_HAS_CONTENT = `(COALESCE((data->'bundle'->'combined'->>'mentions')::numeric, 0) + COALESCE((data->'bundle'->'combined'->>'citations')::numeric, 0)
  + COALESCE((data->'bundle'->'combined'->>'citedPages')::numeric, 0) + COALESCE((data->'bundle'->'combined'->>'audience')::numeric, 0) > 0
  OR COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(data->'bundle'->'combined'->'prompts') = 'array' THEN data->'bundle'->'combined'->'prompts' END), 0) > 0)`;

/**
 * The site a limit applies to, or null when the caller didn't say: then nothing is trimmed, because
 * trimming every site's runs together lets saving for one client remove another's. Rows with no site
 * (saved before runs had one) never count towards any site's limit, and are never trimmed by one.
 */
function limitScope(fn: string, tool: HistoryTool, scope: string | undefined): string | null {
  if (scope !== undefined) return brainScopeOf(scope);
  console.warn(`[history] ${fn}("${tool}") was not given a site, so every run was kept.`);
  return null;
}

/**
 * Every run of a tool is kept for one query, but a full `AuditReport` is megabytes, so
 * retention has to be bounded. Keeps the `keep` most recent rows of one site and drops the rest.
 */
export async function pruneToolHistory(
  tool: HistoryTool,
  query: string,
  keep = 20,
  /** The site (Brain scope, or a property) the limit applies to: each keeps its own `keep` runs. Without it, nothing is trimmed. */
  scope?: string,
): Promise<void> {
  const site = limitScope("pruneToolHistory", tool, scope);
  if (site === null) return;
  const client = await db();
  if (!client) return;
  // A saved AI mentions report that found nothing never outlasts one that found something: a dozen empty
  // runs (an outage, before they stopped being filed) must not push a paid report out.
  const order = tool === "aivis" ? `${AIVIS_HAS_CONTENT} DESC, created_at DESC` : "created_at DESC";
  try {
    const { rows } = await client.query<{ id: string }>(
      `DELETE FROM history WHERE tool=$1 AND query=$2 AND scope=$4 AND id NOT IN (
         SELECT id FROM history WHERE tool=$1 AND query=$2 AND scope=$4
          ORDER BY ${order} LIMIT $3
       ) RETURNING id`,
      [tool, query, keep, site],
    );
    tellBrainRemoved(rows.map((r) => r.id));
  } catch {
    // Pruning is best-effort — never fail the write it follows.
  }
}

/**
 * The runs of one lookup, narrower than tool + query: its engine and market columns, and for a SERP row
 * the device its report was fetched on (`data.report.device`, absent = desktop: rows saved before it was
 * kept). Used where one keyword's runs of different engines, markets or devices must not crowd each
 * other out (the SERP Analyzer's Google AI Mode answers).
 */
export interface HistoryMatch {
  /**
   * The site (Brain scope, or a property). pruneHistoryRuns trims nothing without it, and findHistoryRun
   * only looks at that site's runs with it. Rows with no site (saved before runs had one) never match it.
   */
  scope?: string;
  engine?: string | null;
  location?: string | null;
  language?: string | null;
  device?: "desktop" | "mobile";
}

function matchSql(match: HistoryMatch, first: number): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    clauses.push(sql.replace("?", `$${first + params.length - 1}`));
  };
  if (match.engine !== undefined) add("COALESCE(engine,'')=?", match.engine ?? "");
  if (match.location !== undefined) add("COALESCE(location,'')=?", match.location ?? "");
  if (match.language !== undefined) add("COALESCE(language,'')=?", match.language ?? "");
  if (match.device !== undefined) add("COALESCE(data->'report'->>'device','desktop')=?", match.device);
  if (match.scope !== undefined) add("scope=?", brainScopeOf(match.scope));
  return { sql: clauses.map((c) => ` AND ${c}`).join(""), params };
}

/** pruneToolHistory for one lookup (`match`): keeps its `keep` newest runs, leaves every other run alone. */
export async function pruneHistoryRuns(tool: HistoryTool, query: string, keep: number, match: HistoryMatch): Promise<void> {
  if (limitScope("pruneHistoryRuns", tool, match.scope) === null) return;
  const client = await db();
  if (!client) return;
  const m = matchSql(match, 4);
  try {
    const { rows } = await client.query<{ id: string }>(
      `DELETE FROM history WHERE tool=$1 AND query=$2${m.sql} AND id NOT IN (
         SELECT id FROM history WHERE tool=$1 AND query=$2${m.sql} ORDER BY created_at DESC LIMIT $3
       ) RETURNING id`,
      [tool, query, keep, ...m.params],
    );
    tellBrainRemoved(rows.map((r) => r.id));
  } catch {
    // Pruning is best-effort — never fail the write it follows.
  }
}

/** The newest run of one lookup (`match`), with its data — findHistoryEntry narrowed to a market and device. */
export async function findHistoryRun(tool: HistoryTool, query: string, match: HistoryMatch): Promise<HistoryDetail | null> {
  const client = await db();
  if (!client) return null;
  const m = matchSql(match, 3);
  try {
    const { rows } = await client.query(`SELECT * FROM history WHERE tool=$1 AND query=$2${m.sql} ORDER BY created_at DESC LIMIT 1`, [tool, query, ...m.params]);
    return rows[0] ? { ...toItem(rows[0]), data: rows[0].data } : null;
  } catch {
    return null;
  }
}

/** Newest first, buffered rows merged in and de-duplicated by id (buffer wins). */
export async function listHistory(tool?: HistoryTool, limit = 200): Promise<HistoryItem[]> {
  const client = await db();
  let persisted: HistoryItem[] = [];

  if (client) {
    try {
      const result = tool
        ? await client.query(
            `SELECT ${LIST_COLUMNS} FROM history WHERE tool=$1 ORDER BY created_at DESC LIMIT $2`,
            [tool, limit],
          )
        : await client.query(
            `SELECT ${LIST_COLUMNS} FROM history ORDER BY created_at DESC LIMIT $1`,
            [limit],
          );
      persisted = result.rows.map(toItem);
    } catch {
      persisted = [];
    }
  }

  const pending = bufferList(tool).map(pendingToItem);
  const seen = new Set<string>();
  const merged: HistoryItem[] = [];
  for (const item of [...pending, ...persisted]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }

  merged.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return merged.slice(0, limit);
}

export async function getHistoryEntry(id: string): Promise<HistoryDetail | null> {
  const client = await db();
  if (client) {
    try {
      const { rows } = await client.query("SELECT * FROM history WHERE id=$1", [id]);
      // jsonb comes back already parsed — don't run it through JSON.parse again.
      if (rows[0]) return { ...toItem(rows[0]), data: rows[0].data };
    } catch {
      // fall through to the buffer
    }
  }
  const pending = bufferGet(id);
  return pending ? pendingToDetail(pending) : null;
}

/**
 * Replace one row's `data` in place.
 *
 * Needed when a stored record carries settings as well as results — flipping a setting
 * must not mint a new history row, or a schedule toggle would look like another run.
 * Returns false when the row is only in the write buffer (not yet persisted).
 */
export async function updateHistoryData(id: string, data: unknown): Promise<boolean> {
  const client = await db();
  if (!client) return false;
  try {
    const res = await client.query("UPDATE history SET data=$2::jsonb WHERE id=$1", [
      id,
      JSON.stringify(data ?? null),
    ]);
    return (res.rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * The most recent run matching a tool+query(+engine) — powers "already ran this" reuse.
 *
 * With `scope`, only a run filed under that Brain counts: the same domain audited while another
 * property was selected is that property's run, and opening it here showed one Brain's report
 * under another's name. Omitted, any Brain matches (chats are keyed by a conversation id, which
 * is unique on its own).
 */
export async function findHistoryEntry(
  tool: HistoryTool,
  query: string,
  engine?: string | null,
  scope?: string,
): Promise<HistoryDetail | null> {
  const client = await db();
  if (client) {
    try {
      const { rows } =
        scope === undefined
          ? await client.query(
              "SELECT * FROM history WHERE tool=$1 AND query=$2 AND COALESCE(engine,'')=$3 ORDER BY created_at DESC LIMIT 1",
              [tool, query, engine ?? ""],
            )
          : await client.query(
              "SELECT * FROM history WHERE tool=$1 AND query=$2 AND COALESCE(engine,'')=$3 AND COALESCE(scope,'')=$4 ORDER BY created_at DESC LIMIT 1",
              [tool, query, engine ?? "", scope],
            );
      if (rows[0]) return { ...toItem(rows[0]), data: rows[0].data };
    } catch {
      // fall through to the buffer
    }
  }
  const pending = bufferFind(tool, query, engine ?? null, scope);
  return pending ? pendingToDetail(pending) : null;
}

/**
 * Delete one saved result. Deleting it is also the user asking the app to forget it, so the Brain
 * forgets what came only from this result, and keeps what other saved results still support
 * (lib/brain/result-removed). It's all or nothing: if it can't be done, the result stays in the list
 * and can be deleted again. That's only logged, unless `orThrow`: a route uses it so the page never
 * says something is deleted when it isn't. The import is dynamic because lib/brain imports this
 * module (backfill).
 */
export async function deleteHistoryEntry(id: string, opts: { orThrow?: boolean } = {}): Promise<void> {
  if (!(await db())) {
    if (opts.orThrow && !bufferGet(id)) throw new Error("db_unavailable");
    return bufferDelete(id);
  }
  try {
    await (await import("@/lib/brain/result-removed")).deleteResult(id);
  } catch (err) {
    console.error("[history] could not delete a result, so nothing was changed:", (err as Error).message);
    if (opts.orThrow) throw err;
  }
}

/**
 * Clear one tool's history (or everything), and forget what the Brain made from it, as
 * deleteHistoryEntry does. Returns the total rows removed: 0 if it couldn't be done, or an error
 * with `orThrow`.
 */
export async function clearHistory(tool?: HistoryTool, opts: { orThrow?: boolean } = {}): Promise<number> {
  if (!(await db())) return bufferClear(tool);
  try {
    return await (await import("@/lib/brain/result-removed")).clearResults(tool);
  } catch (err) {
    console.error("[history] could not clear history, so nothing was changed:", (err as Error).message);
    if (opts.orThrow) throw err;
    return 0;
  }
}

export async function countHistory(tool?: HistoryTool): Promise<number> {
  const client = await db();
  let count = 0;
  if (client) {
    try {
      const result = tool
        ? await client.query("SELECT COUNT(*)::int AS n FROM history WHERE tool=$1", [tool])
        : await client.query("SELECT COUNT(*)::int AS n FROM history");
      count += Number((result.rows[0] as { n?: number } | undefined)?.n ?? 0);
    } catch {
      // fall back to the buffer count alone
    }
  }
  return count + bufferCount(tool);
}

/** Storage health, surfaced next to the memory settings so users can see spillover. */
export async function historyStatus(): Promise<HistoryStatus> {
  const client = await db();
  return { postgres: client !== null, pending: bufferCount() };
}
