/**
 * Which saved results (history rows) a Brain item was made from.
 *
 * Several results can be one item: every audit of a site, say, or every report on one brand. The item
 * shows the latest, and `meta.historyId` names only that one, so it can't say whether other results
 * still support the item. `meta.fromResults` names every result that was recorded into it. It's
 * written in the same statement as the item, so the two can't disagree, and it's forgotten, backed up
 * and restored with it.
 *
 * Only results the Brain RECORDED are in the list. Others can have the same lookup and must never
 * bring an item back, or fill it with their text:
 *   - automatic ones (a scheduled refresh, or a chat saved halfway through a reply);
 *   - ones saved while remembering was paused;
 *   - ones recorded before the user chose Forget. An item made after that starts a new list.
 *
 * Items from before the list existed get one the first time it's needed (`resultsOf`), worked out
 * from what the Brain kept about them (`likelyResults`).
 *
 * Every lookup here throws when it fails: "couldn't look" must never be taken for "there are none".
 * Like ./store, this joins the transaction it's called in. Server-only.
 */

import { bufferGet, bufferListLight } from "@/lib/history/buffer";
import type { HistoryTool } from "@/lib/history/types";
import { itemIdOf, type BrainHistoryRow } from "./extract";
import { iso } from "./store";
import { brainDb, type BrainDb } from "./tx";
import type { BrainEvent } from "./types";

/** The item's own list of the results it was made from, in its meta. */
export const FROM_RESULTS = "fromResults";

/** Every kind of saved result. A Brain item's kind is its result's tool. */
export const RESULT_TOOLS: readonly HistoryTool[] = [
  "keyword",
  "serp",
  "backlinks",
  "domain",
  "audit",
  "aivis",
  "brandperf",
  "promptresearch",
  "airesponses",
  "llms",
  "chat",
];

/** A saved result without its data, which can be megabytes. */
export type ResultRow = Omit<BrainHistoryRow, "data" | "createdAt" | "scope"> & { scope: string; createdAt: string };

/** A Brain item, as far as its results are concerned. */
export interface ResultItem {
  id: string;
  kind: HistoryTool;
  scope: string;
  hits: number;
  createdAt: string;
  lastSeenAt: string;
  meta: Record<string, unknown>;
}

export async function needDb(): Promise<BrainDb> {
  const db = await brainDb();
  if (!db) throw new Error("db_unavailable");
  return db;
}

/** The id of the saved result an event records, or null for an event about anything else. */
export const resultIdOf = (ev: BrainEvent): string | null => {
  const id = ev.meta?.historyId;
  return typeof id === "string" && id && ev.sourceKey === `history:${id}` ? id : null;
};

const ROW = "id, tool, query, engine, location, language, title, subtitle, created_at, COALESCE(scope, '') AS scope";
type DbRow = Omit<ResultRow, "createdAt"> & { created_at: unknown };
const fromDb = ({ created_at, ...row }: DbRow): ResultRow => ({ ...row, createdAt: iso(created_at) });

/** One saved result, in the database or still waiting in the write buffer. */
export async function resultRow(id: string): Promise<ResultRow | null> {
  const { rows } = await (await needDb()).query<DbRow>(`SELECT ${ROW} FROM history WHERE id = $1`, [id]);
  if (rows[0]) return fromDb(rows[0]);
  return bufferGet(id);
}

/** A saved result's data, as it was saved. Undefined when the result is gone. */
export async function resultData(id: string): Promise<{ data: unknown } | undefined> {
  const { rows } = await (await needDb()).query<{ data: unknown }>("SELECT data FROM history WHERE id = $1", [id]);
  if (rows[0]) return { data: rows[0].data };
  const waiting = bufferGet(id);
  // eventFromHistory also reads data that's still text.
  return waiting ? { data: waiting.data } : undefined;
}

/** Which of these results are still saved. */
export async function stillSaved(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { rows } = await (await needDb()).query<{ id: string }>("SELECT id FROM history WHERE id = ANY($1::text[])", [ids]);
  const found = new Set(rows.map((r) => r.id));
  for (const id of ids) if (!found.has(id) && bufferGet(id)) found.add(id);
  return found;
}

/**
 * Every saved result for the same lookup as an item, in the item's own Brain, newest first. Keys are
 * compared the way the Brain makes them ("Trail Shoes" and "trail  shoes" are one item), which SQL
 * can't do exactly, so SQL only narrows it down to the tool and the Brain.
 */
export async function sameLookup(item: Pick<ResultItem, "id" | "kind" | "scope" | "meta">): Promise<ResultRow[]> {
  // A chat's key is exactly its conversation id, and there can be thousands of chats.
  const chat = item.kind === "chat" && typeof item.meta.query === "string" ? item.meta.query : null;
  const { rows } = await (await needDb()).query<DbRow>(
    `SELECT ${ROW} FROM history
      WHERE tool = $1 AND COALESCE(scope, '') = $2 AND ($3::text IS NULL OR query = $3)`,
    [item.kind, item.scope, chat],
  );
  const all = new Map<string, ResultRow>();
  for (const row of bufferListLight(item.kind)) all.set(row.id, row);
  for (const row of rows) all.set(row.id, fromDb(row));
  return [...all.values()]
    .filter((row) => itemIdOf(row) === item.id)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1));
}

/** The item with this id, when it was made from saved results. An X Master chat, for one, wasn't. */
export async function resultItem(id: string): Promise<ResultItem | null> {
  const { rows } = await (await needDb()).query<{
    id: string;
    kind: string;
    scope: string | null;
    hits: number | string;
    created_at: unknown;
    last_seen_at: unknown;
    meta: unknown;
  }>("SELECT id, kind, scope, hits, created_at, last_seen_at, meta FROM brain_nodes WHERE id = $1", [id]);
  const row = rows[0];
  if (!row || !(RESULT_TOOLS as readonly string[]).includes(row.kind)) return null;
  const meta = row.meta && typeof row.meta === "object" ? (row.meta as Record<string, unknown>) : {};
  if (typeof meta.historyId !== "string" && !Array.isArray(meta[FROM_RESULTS])) return null;
  return {
    id: row.id,
    kind: row.kind as HistoryTool,
    scope: row.scope ?? "",
    hits: Number(row.hits) || 1,
    createdAt: iso(row.created_at),
    lastSeenAt: iso(row.last_seen_at),
    meta,
  };
}

/**
 * Which results an older item, from before the list existed, was made from. Pure.
 *
 * The Brain marked every result it dealt with, but the same way whether it recorded it or skipped it
 * because remembering was paused. Forgetting an item doesn't remove the marks either. So the marks
 * alone aren't enough, and the item itself has to agree:
 *
 *   - Its dates run from the first result recorded into it to the last. A result outside them was
 *     never part of it: it was recorded before a Forget, say. The item's own result is always inside
 *     its dates; if it isn't, the dates were changed later and prove nothing, so they aren't used.
 *   - Its `hits` count the results recorded into it, including any deleted since (a chat counts once,
 *     however often it's saved). More results than hits means some were never recorded, with nothing
 *     to say which. Then only the certain ones count: the item's own result, and any that gave it its
 *     first or last date.
 */
export function likelyResults(
  item: Pick<ResultItem, "kind" | "hits" | "createdAt" | "lastSeenAt"> & { historyId: string | null },
  results: { id: string; createdAt: string; recorded: boolean }[],
): string[] {
  const first = Date.parse(item.createdAt);
  const last = Date.parse(item.lastSeenAt);
  const at = (r: { createdAt: string }) => Date.parse(r.createdAt);
  const inside = (r: { createdAt: string }) => at(r) >= first && at(r) <= last;
  const own = results.find((r) => r.id === item.historyId);
  const datesHold = !own || inside(own);
  const likely = results.filter((r) => r === own || (r.recorded && (!datesHold || inside(r))));
  const sure =
    item.kind === "chat" || likely.length <= item.hits
      ? likely
      : likely.filter((r) => r === own || (datesHold && (at(r) === first || at(r) === last)));
  return sure.map((r) => r.id);
}

/**
 * The results an item was made from: its own list, or for an older item, one worked out now and
 * kept. It can include results that have been deleted since (see stillSaved). Call it only from the
 * Brain's write queue (./ingest inBrainQueue), like everything else that changes an item.
 */
export async function resultsOf(item: ResultItem): Promise<string[]> {
  const listed = item.meta[FROM_RESULTS];
  if (Array.isArray(listed)) return listed.filter((id): id is string => typeof id === "string");

  const db = await needDb();
  const same = await sameLookup(item);
  const { rows } = await db.query<{ id: string }>(
    `SELECT x.id FROM unnest($1::text[]) AS x(id)
      WHERE EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || x.id)
        AND NOT EXISTS (SELECT 1 FROM brain_ingested a WHERE a.source_key = 'auto:history:' || x.id)`,
    [same.map((r) => r.id)],
  );
  const recorded = new Set(rows.map((r) => r.id));
  const historyId = typeof item.meta.historyId === "string" ? item.meta.historyId : null;
  const found = likelyResults(
    { ...item, historyId },
    same.map((r) => ({ id: r.id, createdAt: r.createdAt, recorded: recorded.has(r.id) })),
  );
  // Even when it's no longer saved, the item's text came from it.
  if (historyId && !found.includes(historyId)) found.push(historyId);
  // Nothing about the item itself changes, so touched_at stays as it is.
  await db.query("UPDATE brain_nodes SET meta = jsonb_set(meta, $2::text[], $3::jsonb) WHERE id = $1", [
    item.id,
    [FROM_RESULTS],
    JSON.stringify(found),
  ]);
  item.meta[FROM_RESULTS] = found;
  return found;
}
