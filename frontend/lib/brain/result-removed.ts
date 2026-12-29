/**
 * Keeping the Brain in step when saved results go (./results says which results an item has).
 *
 * The user deleted them (`deleteResult`, `clearResults`):
 *   - While any result an item was made from is left, the item stays. If its text came from one that
 *     went, it's rebuilt from the newest that's left. Its dates and hits follow what's left either way.
 *   - When the last one goes, the item goes, with its text for AI chat, the links to its topics, and
 *     the topics nothing else uses. Nothing private may outlive the result it came from.
 *   - A result the Brain never recorded (./results) changes nothing, unless it was the last result
 *     saved for that lookup. Then the item has nothing left to support it, and the user has nothing
 *     left to delete it by. A chat deleted while its reply is being written is one of these.
 *
 * They made room for newer ones (`resultsTrimmed`: a limit, or a newer run of the same lookup). Nobody
 * asked to forget anything, so the Brain keeps as much as it always has: an item never goes. If its
 * text came from one that went, and another it was made from is left, it's rebuilt from that one.
 *
 * Deleting the results and changing their items is one transaction, in the same queue as recording:
 *   - A crash or an error can't leave a result deleted but still remembered, or the other way round.
 *   - A result that was still waiting to be recorded isn't there any more when its turn comes, so it
 *     isn't recorded (./ingest).
 *
 * Inside the transaction, use `needDb()` and ./store. Never use pg() (./tx says why).
 *
 * Server-only.
 */

import { bufferClear, bufferDelete } from "@/lib/history/buffer";
import type { HistoryTool } from "@/lib/history/types";
import { eventFromHistory, itemIdOf } from "./extract";
import { inBrainQueue, indexRebuilt, replaceContent } from "./ingest";
import { ensureScopesMigrated } from "./migrate";
import { clip } from "./normalize";
import {
  FROM_RESULTS,
  RESULT_TOOLS,
  needDb,
  resultData,
  resultItem,
  resultRow,
  resultsOf,
  sameLookup,
  type ResultItem,
  type ResultRow,
} from "./results";
import { BRAIN_KB_SQL, edgeTombKey, forgetInBackup, forgetNodes, legacyIdOf, tombstone } from "./store";
import { inTransaction } from "./tx";
import { BRAIN_RUN_KINDS, type BrainEvent } from "./types";

/** Items rebuilt in a transaction, to index once it's saved. */
type Rebuilt = { id: string; event: BrainEvent }[];

/** Do it in the Brain's queue, in one transaction, then index what was rebuilt. */
async function change<T>(work: (rebuilt: Rebuilt) => Promise<T>, after: (done: T) => void = () => undefined): Promise<T> {
  return inBrainQueue(async () => {
    // Before the transaction: it needs the database for itself.
    await ensureScopesMigrated();
    const rebuilt: Rebuilt = [];
    const done = await inTransaction(() => work(rebuilt));
    try {
      after(done);
    } finally {
      for (const item of rebuilt) indexRebuilt(item.id, item.event);
    }
    return done;
  });
}

/**
 * Delete one saved result, and bring its item into line with the results that are left. Throws when
 * that can't be done, and then nothing has changed.
 */
export async function deleteResult(id: string): Promise<void> {
  if (!id) return;
  await change(
    async (rebuilt) => {
      const db = await needDb();
      // The item the result's own details lead to. Its stored ids can name an earlier result: each
      // save of a chat replaces the last one, and not every save is recorded.
      const row = await resultRow(id);
      const { rows } = await db.query<{ id: string }>(
        `SELECT id FROM brain_nodes WHERE meta->>'historyId' = $1 OR (meta->'${FROM_RESULTS}') ? $1`,
        [id],
      );
      const items: { item: ResultItem; from: string[] }[] = [];
      for (const itemId of new Set([...(row ? [itemIdOf(row)] : []), ...rows.map((r) => r.id)])) {
        const item = await resultItem(itemId);
        // An older item's list is worked out while the result is still there to be counted.
        if (item) items.push({ item, from: await resultsOf(item) });
      }
      await db.query("DELETE FROM history WHERE id = $1", [id]);
      for (const { item, from } of items) await settleDeleted(item, from, id, rebuilt);
    },
    () => bufferDelete(id),
  );
}

/**
 * Delete every saved result of one tool, or of them all, and forget their items. Returns how many
 * results went. Throws when that can't be done, and then nothing has changed.
 */
export async function clearResults(tool?: HistoryTool): Promise<number> {
  const tools = tool ? [tool] : [...RESULT_TOOLS];
  let buffered = 0;
  const removed = await change(
    async () => {
      const db = await needDb();
      const { rows } = await db.query<{ id: string }>(
        // X Master's chats are items of the same kind, but they're saved with their profile, not in
        // history. Clearing AI chat's history deletes none of them, so their items stay.
        `SELECT id FROM brain_nodes
          WHERE kind = ANY($1::text[])
            AND NOT (kind = 'chat' AND scope LIKE 'x:@%' AND NOT (meta ? 'historyId') AND NOT (meta ? '${FROM_RESULTS}'))`,
        [tools],
      );
      const gone = tool ? await db.query("DELETE FROM history WHERE tool = $1", [tool]) : await db.query("DELETE FROM history");
      const ids = rows.map((r) => r.id);
      const near = await entitiesNear(ids);
      await forgetNodes(ids);
      await tidyEntities(near);
      return gone.rowCount;
    },
    () => {
      buffered = bufferClear(tool);
    },
  );
  return removed + buffered;
}

/**
 * These results were removed to make room for newer ones, and are already gone. Never throws: the
 * items are still right to keep, and the next delete of a result checks them again.
 */
export async function resultsTrimmed(ids: string[]): Promise<void> {
  if (!ids.length) return;
  try {
    await change(async (rebuilt) => {
      const { rows } = await (await needDb()).query<{ id: string }>(
        "SELECT id FROM brain_nodes WHERE meta->>'historyId' = ANY($1::text[])",
        [ids],
      );
      for (const { id } of rows) {
        const item = await resultItem(id);
        if (!item) continue;
        const from = await resultsOf(item);
        const left = (await sameLookup(item)).filter((r) => from.includes(r.id));
        if (!left.length || left.some((r) => r.id === item.meta.historyId)) continue;
        // The first date stays: how far back the Brain remembers doesn't depend on history's limits.
        await rebuild(item, left, { first: item.createdAt, hits: item.hits }, rebuilt);
      }
    });
  } catch (err) {
    console.warn("[brain] could not refresh items after older results were removed:", (err as Error).message);
  }
}

/** Bring one item into line after `deleted`, a result the user deleted. `from` is its list before that. */
async function settleDeleted(item: ResultItem, from: string[], deleted: string, rebuilt: Rebuilt): Promise<void> {
  const same = (await sameLookup(item)).filter((r) => r.id !== deleted);
  const left = same.filter((r) => from.includes(r.id));
  const wasPart = from.includes(deleted) || item.meta.historyId === deleted;
  // Never part of this item, and there are still others with the same lookup: it's not about this.
  if (!wasPart && same.length) return;

  const near = await entitiesNear([item.id]);
  if (!left.length) {
    await forgetNodes([item.id]);
  } else {
    const first = left[left.length - 1].createdAt;
    // A chat counts one visit however often it's saved. Anything else counted one for this result.
    const hits = item.kind === "chat" ? item.hits : Math.max(left.length, item.hits - (from.includes(deleted) ? 1 : 0));
    if (left[0].id === item.meta.historyId) {
      // Its text came from the newest one that's left, so it's still right, and so is its search index.
      await (await needDb()).query(
        `UPDATE brain_nodes
            SET created_at = $2::timestamptz, last_seen_at = $3::timestamptz, hits = $4, meta = meta || $5::jsonb,
                touched_at = date_trunc('milliseconds', now())
          WHERE id = $1`,
        [item.id, first, left[0].createdAt, hits, JSON.stringify({ [FROM_RESULTS]: left.map((r) => r.id) })],
      );
    } else {
      await rebuild(item, left, { first, hits }, rebuilt);
      near.push(...(await entitiesNear([item.id])));
    }
    await forgetOldCopy(item, left);
  }
  await tidyEntities(near);
}

/** Make an item say only what the newest of these results says. */
async function rebuild(item: ResultItem, left: ResultRow[], keep: { first: string; hits: number }, rebuilt: Rebuilt): Promise<void> {
  const db = await needDb();
  const newest = left[0];
  const saved = await resultData(newest.id);
  if (!saved) throw new Error(`result ${newest.id} could not be read`);
  const event = eventFromHistory({ ...newest, data: saved.data });

  // Everything is replaced. Recording merges with what's there (./store upsertNodes), which would
  // keep whatever the deleted result had and this one doesn't. Replacing meta also drops the marks
  // that say the old text was indexed.
  await db.query(
    `UPDATE brain_nodes
        SET label = $2, summary = $3, ref = $4, href = $5, property = $6, meta = $7::jsonb, embedding = NULL,
            created_at = $8::timestamptz, last_seen_at = $9::timestamptz, hits = $10,
            touched_at = date_trunc('milliseconds', now())
      WHERE id = $1`,
    [
      item.id,
      clip(event.label, 200),
      event.summary ? clip(event.summary, 1500) : null,
      event.ref ?? null,
      event.href ?? null,
      event.property ?? null,
      JSON.stringify({ ...event.meta, [FROM_RESULTS]: left.map((r) => r.id) }),
      keep.first,
      newest.createdAt,
      keep.hits,
    ],
  );
  // What AI chat could still find, and the links to similar runs, both came from the old text.
  await db.query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL} AND url = $1`, [`brain://${item.id}`]);
  const similar = await db.query<{ source: string; target: string }>(
    "DELETE FROM brain_edges WHERE kind = 'similar' AND (source = $1 OR target = $1) RETURNING source, target",
    [item.id],
  );
  await tombstone(similar.rows.map((e) => ({ kind: "edge" as const, key: edgeTombKey(e.source, e.target, "similar") })));
  await replaceContent(item.id, event);
  rebuilt.push({ id: item.id, event });
}

/** Whether this database has the copy kept from before Brains were split (./migrate). Most don't. */
async function hasOldCopy(): Promise<boolean> {
  const { rows } = await (await needDb()).query<{ there: boolean }>("SELECT to_regclass('brain_nodes_pre_scope') IS NOT NULL AS there");
  return rows[0]?.there === true;
}

/** The copy of this item kept from before Brains were split must not keep a deleted result's text. */
async function forgetOldCopy(item: ResultItem, left: ResultRow[]): Promise<void> {
  if (!(await hasOldCopy())) return;
  const db = await needDb();
  const old = legacyIdOf(item.id, item.scope);
  const copy = await db.query<{ hid: string | null }>("SELECT meta->>'historyId' AS hid FROM brain_nodes_pre_scope WHERE id = $1", [old]);
  if (copy.rows[0] && !left.some((r) => r.id === copy.rows[0].hid)) await forgetInBackup(db, [old]);
}

/* ------------------------------------------------------------------ topics, sites and pages */

interface Entity {
  id: string;
  scope: string;
}

/** The topics, sites and pages these items (and the tool calls made in them) point at, and the sites of those pages. */
async function entitiesNear(ids: string[]): Promise<Entity[]> {
  if (!ids.length) return [];
  const { rows } = await (await needDb()).query<Entity>(
    `WITH items AS (
       SELECT unnest($1::text[]) AS id
       UNION
       SELECT e.source FROM brain_edges e WHERE e.target = ANY($1::text[]) AND e.kind = 'derived'
     ), near AS (
       SELECT e.target AS id FROM brain_edges e JOIN items ON items.id = e.source WHERE e.kind IN ('mentions', 'about')
     )
     SELECT n.id, COALESCE(n.scope, '') AS scope FROM brain_nodes n
      WHERE n.id IN (
        SELECT id FROM near
        UNION
        SELECT e.target FROM brain_edges e JOIN near ON near.id = e.source WHERE e.kind = 'within'
      )`,
    [ids],
  );
  return rows;
}

/** After a delete: neither what's left of these, nor the copy kept from before Brains were split, may show what went. */
async function tidyEntities(entities: Entity[]): Promise<void> {
  const ids = [...new Set(entities.map((e) => e.id))];
  if (!ids.length) return;
  await narrowDates(ids);

  if (!(await hasOldCopy())) return;
  const db = await needDb();
  // The copy has one of each for all the sites together. It's still needed while any Brain has its own
  // (each of those is the old id after its Brain's name, as in legacyIdOf).
  const unused = await db.query<{ id: string }>(
    `SELECT o.id FROM brain_nodes_pre_scope o
      WHERE o.id = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1 FROM brain_nodes n
           WHERE CASE WHEN n.scope <> '' AND starts_with(n.id, n.scope || '::') THEN substr(n.id, length(n.scope) + 3) ELSE n.id END = o.id
        )`,
    [[...new Set(entities.map((e) => legacyIdOf(e.id, e.scope)))]],
  );
  await forgetInBackup(db, unused.rows.map((r) => r.id));
}

/**
 * Pull these topics', sites' and pages' dates in to when what still mentions them happened, so none
 * shows the date of something deleted. Dates only ever move inwards. Pages go first, because a site
 * can be there only for its pages. A site's or property's own hub, which no run created, is left alone.
 */
async function narrowDates(ids: string[]): Promise<void> {
  const db = await needDb();
  for (const sites of [false, true]) {
    await db.query(
      `WITH span AS (
         SELECT n.id, min(o.created_at) AS first, max(o.last_seen_at) AS last
           FROM brain_nodes n
           JOIN brain_edges e ON e.target = n.id OR e.source = n.id
           JOIN brain_nodes o ON o.id = CASE WHEN e.target = n.id THEN e.source ELSE e.target END
          WHERE n.id = ANY($1::text[]) AND n.property IS NULL AND (n.kind = 'site') = $3
            AND (o.kind = ANY($2::text[]) OR ($3 AND o.kind = 'page' AND e.kind = 'within'))
          GROUP BY n.id
       )
       UPDATE brain_nodes n
          SET created_at = GREATEST(n.created_at, span.first), last_seen_at = LEAST(n.last_seen_at, span.last),
              touched_at = date_trunc('milliseconds', now())
         FROM span
        WHERE n.id = span.id AND (n.created_at < span.first OR n.last_seen_at > span.last)
          AND GREATEST(n.created_at, span.first) <= LEAST(n.last_seen_at, span.last)`,
      [ids, [...BRAIN_RUN_KINDS], sites],
    );
  }
}
