/**
 * Cleanup targets that live in the database.
 *
 * Every deletion goes through the function the feature's own route uses, so the Brain, the
 * knowledge base and the in-DB safety tables stay consistent: a history row goes through
 * deleteHistoryEntry (which forgets its Brain run), a flow through deleteFlow + forgetFlow, and
 * so on. Where a feature had no delete path at all (old X posts and their snapshots, unsaved
 * ideas, RSS items, cached Search Console blobs, stored files) the store gained one small helper.
 *
 * Sizes come from Postgres, never from JSON length (TOAST compresses JSONB ~40×): each row's
 * pg_column_size, scaled by that table's pg_total_relation_size / sum(pg_column_size), so
 * deleting every row of a table accounts for the whole table — heap, TOAST and indexes.
 *
 * Server-only.
 */

import { lstat } from "node:fs/promises";
import path from "node:path";
import { BackupError } from "@/lib/backup/jobs";
import { dataDir, isInside } from "@/lib/backup/paths";
import { formatBytes, type CleanupTargetId } from "@/lib/backup/types";
import type { Pg } from "@/lib/db/pg";
import { historyStatus, deleteHistoryEntry } from "@/lib/history/store";
import { forgetNode } from "@/lib/brain/store";
import { BRAIN_RUN_KINDS } from "@/lib/brain/types";
import { BRAIN_KIND_LABEL } from "@/lib/brain/labels";
import { isBrainKbNamespace } from "@/lib/brain/scope";
import { forgetCarousel, forgetFlow, forgetKbSync, forgetPlanner, forgetThumb, recordPlanner } from "@/lib/brain/activity";
import { deleteFlow } from "@/lib/flow/store";
import { deleteCarousel } from "@/lib/carousels/store";
import { deleteProject } from "@/lib/thumbs/projects-store";
import { savePageDiff } from "@/lib/planner/store";
import { parsePageId } from "@/lib/planner/types";
import { clearKnowledgeBase } from "@/lib/kb/store";
import { deleteOrphanPostMetrics, deletePosts } from "@/lib/x/store";
import { deleteUnsavedIdeas } from "@/lib/x/profiles";
import { deleteItems as deleteRssItems } from "@/lib/trends/rss-store";
import { deleteCachedReports, isDisposableReportKey, readSites, reportKeyPrefix, reportsDir } from "@/lib/gsc/store";
import { FILE_STORES, isReferenced, removeStoredFile, storeDir, tidyStores, type StoredFile } from "./files";
import { listFiles } from "./fsutil";
import { propertyLabel, rawMatches, scopeMatches } from "./property";
import { filesByRow, filesInRows, referencedFiles, type RowSet } from "./refs";
import { RSS_KEEP_PER_FEED, historyToolLabel } from "./targets";
import type { Match, Removed, SelectEnv, Selection, StepControl } from "./types";

/* ───────────────────────────── helpers ───────────────────────────── */

export function needDb(db: Pg | null): Pg {
  if (!db) throw new BackupError("internal", "The database isn't available right now, so nothing was changed.");
  return db;
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

const iso = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
};

const clip = (text: unknown, max = 90): string => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const beforeParam = (env: SelectEnv): string | null => (env.before ? env.before.toISOString() : null);

/** Newest first; undated items last. */
const byDateDesc = (a: Match, b: Match): number => (b.date ?? "").localeCompare(a.date ?? "");

/**
 * Bytes on disk per byte of row data, per table. pg_total_relation_size covers the heap, its
 * TOAST table and every index; dividing by the rows' pg_column_size spreads that over the rows,
 * so the shares of all rows add up to the whole table.
 */
class Shares {
  private readonly cache = new Map<string, Promise<number>>();
  constructor(private readonly db: Pg) {}

  ratio(table: string): Promise<number> {
    let p = this.cache.get(table);
    if (!p) {
      p = this.db
        .query<{ total: number | string | null; rows: number | string | null }>(
          `SELECT pg_total_relation_size(to_regclass($1))::bigint AS total,
                  (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM ${ident(table)} t)::bigint AS rows`,
          [table],
        )
        .then((r) => {
          const total = Number(r.rows[0]?.total ?? 0);
          const rows = Number(r.rows[0]?.rows ?? 0);
          return rows > 0 ? total / rows : 1;
        });
      this.cache.set(table, p);
    }
    return p;
  }

  async bytes(table: string, rowBytes: number | string | null | undefined): Promise<number> {
    return Math.round(Number(rowBytes ?? 0) * (await this.ratio(table)));
  }
}

/** Of `ids`, the ones a table still has — what a delete that swallows its errors really removed. */
async function stillThere(db: Pg, table: string, idColumn: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `SELECT ${ident(idColumn)}::text AS id FROM ${ident(table)} WHERE ${ident(idColumn)}::text = ANY($1::text[])`,
    [ids],
  );
  return new Set(rows.map((r) => r.id));
}

/** Files (in any store) with exactly these names. */
async function filesNamed(names: Iterable<string>): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  for (const name of names) {
    for (const store of FILE_STORES) {
      if (!store.valid.test(name) || !isInside(dataDir(), storeDir(store))) continue;
      const abs = path.join(storeDir(store), ...name.split("/"));
      try {
        const st = await lstat(abs);
        if (st.isFile()) out.push({ store, name, abs, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // not in this store
      }
    }
  }
  return out;
}

/**
 * Of the files `names` point at, the ones nothing else in the database refers to. Before the
 * rows are deleted pass them as `rows` (they are left out of the scan); after, pass [].
 */
async function unreferencedOf(db: Pg, names: Set<string>, rows: RowSet[]): Promise<StoredFile[]> {
  if (!names.size) return [];
  const candidates = await filesNamed(names);
  if (!candidates.length) return [];
  const others = await referencedFiles(db, rows);
  return candidates.filter((f) => !isReferenced(f, others));
}

/**
 * A preview's per-item size includes the files that item alone frees, so the sample adds up to
 * the total. A run counts those files as it actually deletes them instead; this remembers the
 * file part of each match so it is not counted twice.
 */
const fileShare = new WeakMap<Match, number>();

/**
 * Find the files only the matched rows use, add each file's size to the first match that names
 * it, and say so in the notes. `owner` maps a row id to its match id when they differ (planner
 * items belong to a page).
 */
async function attachFiles(
  db: Pg,
  matches: Match[],
  rows: RowSet[],
  notes: string[],
  owner: (rowId: string) => string = (id) => id,
): Promise<void> {
  const byRow = new Map<string, Set<string>>();
  for (const [rowId, names] of await filesByRow(db, rows)) {
    const id = owner(rowId);
    const set = byRow.get(id) ?? new Set<string>();
    for (const n of names) set.add(n);
    byRow.set(id, set);
  }
  const all = new Set<string>();
  for (const names of byRow.values()) for (const n of names) all.add(n);
  const files = await unreferencedOf(db, all, rows);
  if (!files.length) return;
  const bytes = files.reduce((s, f) => s + f.size, 0);
  notes.push(`Includes ${plural(files.length, "file")} (${formatBytes(bytes)}) that nothing else uses.`);
  const claimed = new Set<StoredFile>();
  for (const m of matches) {
    const names = byRow.get(m.id);
    if (!names) continue;
    let extra = 0;
    for (const f of files) {
      if (claimed.has(f) || !names.has(f.name)) continue;
      claimed.add(f);
      extra += f.size;
    }
    if (extra) {
      m.bytes += extra;
      fileShare.set(m, extra);
    }
  }
}

/**
 * Let the event loop run. PGlite executes synchronously inside WASM and settles its promises as
 * microtasks, so a loop of deletes never yields on its own: without this, the server answers no
 * request — not the progress poll, not Cancel — until the whole cleanup is over.
 */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * What an apply had removed so far, keyed by its StepControl — the same object the apply
 * returns, filled in as it goes, so a canceled run can still report it.
 */
export const lastRemoved = new WeakMap<StepControl, Removed>();

const BATCH = 25;

/**
 * Delete matched rows one at a time — Cancel is honoured between items — and after every batch
 * delete the files only that batch used. On Cancel the batch in hand still has its files
 * released before the cancel propagates, so nothing already deleted leaves orphans behind.
 */
async function applyWithFiles(
  db: Pg,
  matches: Match[],
  step: StepControl,
  rowSets: (ids: string[]) => RowSet[],
  deleteOne: (m: Match) => Promise<void>,
  verify: (ids: string[]) => Promise<Set<string>>,
): Promise<Removed> {
  const removed: Removed = { count: 0, bytes: 0 };
  lastRemoved.set(step, removed);
  let done = 0;
  for (let i = 0; i < matches.length; i += BATCH) {
    const batch = matches.slice(i, i + BATCH);
    // Read what the batch refers to while its rows still exist.
    const names = await filesInRows(db, rowSets(batch.map((m) => m.id)));
    const handled: Match[] = [];
    let stop: unknown = null;
    for (const m of batch) {
      try {
        step.check();
      } catch (err) {
        stop = err;
        break;
      }
      await deleteOne(m);
      handled.push(m);
      step.progress(++done, matches.length);
      await breathe();
    }
    if (handled.length) {
      const left = await verify(handled.map((m) => m.id));
      const gone = handled.filter((m) => !left.has(m.id));
      removed.count += gone.length;
      removed.bytes += gone.reduce((s, m) => s + m.bytes - (fileShare.get(m) ?? 0), 0);
      // Every name the batch used, checked against what is left: a row that survived (or was
      // never reached) still refers to its files, so the scan keeps them.
      if (gone.length) {
        for (const f of await unreferencedOf(db, names, [])) if (await removeStoredFile(f)) removed.bytes += f.size;
      }
    }
    if (stop) {
      await tidyStores().catch(() => undefined);
      throw stop;
    }
  }
  await tidyStores().catch(() => undefined);
  return removed;
}

/** Batch deletes through a store helper, verifying what really went. */
async function applyBatches(
  matches: Match[],
  step: StepControl,
  size: number,
  del: (ids: string[]) => Promise<unknown>,
  verify: (ids: string[]) => Promise<Set<string>>,
): Promise<Removed> {
  const removed: Removed = { count: 0, bytes: 0 };
  lastRemoved.set(step, removed);
  let done = 0;
  for (let i = 0; i < matches.length; i += size) {
    step.check();
    const batch = matches.slice(i, i + size);
    const ids = batch.map((m) => m.id);
    await del(ids);
    const left = await verify(ids);
    for (const m of batch) {
      if (left.has(m.id)) continue;
      removed.count++;
      removed.bytes += m.bytes;
    }
    done += batch.length;
    step.progress(done, matches.length);
    await breathe();
  }
  return removed;
}

/** One-at-a-time deletes (each a store call with its own Brain bookkeeping), verified at the end. */
async function applyEach(
  matches: Match[],
  step: StepControl,
  deleteOne: (m: Match) => Promise<void>,
  verify: (ids: string[]) => Promise<Set<string>>,
): Promise<Removed> {
  const removed: Removed = { count: 0, bytes: 0 };
  lastRemoved.set(step, removed);
  const handled: Match[] = [];
  try {
    for (const m of matches) {
      step.check();
      await deleteOne(m);
      handled.push(m);
      step.progress(handled.length, matches.length);
      await breathe();
    }
  } finally {
    // Also on Cancel: report what already went.
    const left = await verify(handled.map((m) => m.id)).catch(() => new Set<string>());
    for (const m of handled) {
      if (left.has(m.id)) continue;
      removed.count++;
      removed.bytes += m.bytes;
    }
  }
  return removed;
}

function selection(
  target: CleanupTargetId,
  matches: Match[],
  notes: string[],
  apply: (step: StepControl) => Promise<Removed>,
): Selection {
  matches.sort(byDateDesc);
  return { target, matches, bytes: matches.reduce((s, m) => s + m.bytes, 0), notes, apply };
}

/** "3 older runs … not tied to any property" — shown when "current" leaves rows out. */
function legacyNote(n: number, what: string): string | null {
  return n
    ? `${plural(n, what)} saved before work was filed per property ${n === 1 ? "isn't" : "aren't"} tied to any property. Choose All properties to include ${n === 1 ? "it" : "them"}.`
    : null;
}

/* ───────────────────────────── history ───────────────────────────── */

async function selectHistory(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  // Rows still in the node:sqlite write buffer are flushed into Postgres first, so they are
  // counted and deleted like every other run.
  await historyStatus().catch(() => undefined);
  const shares = new Shares(db);
  const { rows } = await db.query<{
    id: string;
    tool: string;
    query: string;
    title: string | null;
    created_at: Date;
    scope: string | null;
    size: number;
  }>(
    `SELECT id, tool, query, title, created_at, scope, pg_column_size(h.*)::bigint AS size
       FROM history h
      WHERE ($1::text[] IS NULL OR tool = ANY($1::text[]))
        AND ($2::timestamptz IS NULL OR created_at < $2::timestamptz)
      ORDER BY created_at DESC, id`,
    [env.tools, beforeParam(env)],
  );
  const matches: Match[] = [];
  let legacy = 0;
  for (const r of rows) {
    if (!scopeMatches(r.scope, env.property)) {
      if (r.scope === null) legacy++;
      continue;
    }
    matches.push({
      id: r.id,
      label: `${historyToolLabel(r.tool)} · ${clip(r.title || r.query)}`,
      date: iso(r.created_at),
      bytes: await shares.bytes("history", r.size),
      tool: r.tool,
    });
  }
  const notes = [legacyNote(legacy, "older run")].filter((n): n is string => !!n);
  return selection("history", matches, notes, (step) =>
    applyEach(
      matches,
      step,
      // Forgets the run in the Brain first (forgetHistoryRow), then deletes the row and any
      // buffered copy — exactly what the History drawer's delete does.
      (m) => deleteHistoryEntry(m.id),
      (ids) => stillThere(db, "history", "id", ids),
    ),
  );
}

/* ───────────────────────────── planner ───────────────────────────── */

async function selectPlanner(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{ id: string; page: string; property: string | null; updated_at: Date; size: number }>(
    "SELECT id, page, property, updated_at, pg_column_size(p.*)::bigint AS size FROM planner_items p",
  );
  const pages = new Map<string, { ids: string[]; last: number; size: number }>();
  for (const r of rows) {
    if (!rawMatches(r.property, env.property)) continue;
    const page = pages.get(r.page) ?? { ids: [], last: 0, size: 0 };
    page.ids.push(r.id);
    page.last = Math.max(page.last, new Date(r.updated_at).getTime());
    page.size += Number(r.size);
    pages.set(r.page, page);
  }
  const matches: Match[] = [];
  const itemsOf = new Map<string, string[]>();
  for (const [pageId, page] of pages) {
    // A page is as old as the newest thing on it: one note edited today keeps it.
    if (env.before && page.last >= env.before.getTime()) continue;
    itemsOf.set(pageId, page.ids);
    matches.push({
      id: pageId,
      label: `${parsePageId(pageId)?.label ?? pageId} · ${plural(page.ids.length, "item")}`,
      date: new Date(page.last).toISOString(),
      bytes: await shares.bytes("planner_items", page.size),
    });
  }
  const notes: string[] = [];
  const rowSets = (pageIds: string[]): RowSet[] => [
    { table: "planner_items", idColumn: "id", ids: pageIds.flatMap((p) => itemsOf.get(p) ?? []) },
  ];
  const pageOf = new Map<string, string>();
  for (const [pageId, ids] of itemsOf) for (const id of ids) pageOf.set(id, pageId);
  await attachFiles(db, matches, rowSets(matches.map((m) => m.id)), notes, (id) => pageOf.get(id) ?? id);
  return selection("planner", matches, notes, (step) =>
    applyWithFiles(
      db,
      matches,
      step,
      rowSets,
      async (m) => {
        // The board's own diff-save path, so the delete is transactional like any board edit.
        await savePageDiff(m.id, [], itemsOf.get(m.id) ?? [], null);
        const { rows: left } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM planner_items WHERE page = $1", [
          m.id,
        ]);
        // A page emptied entirely is forgotten in every Brain; a page that still holds another
        // property's items is re-filed so only those remain remembered.
        if (!left[0]?.n) await forgetPlanner(m.id);
        else recordPlanner(m.id);
      },
      async (pageIds) => {
        const ids = pageIds.flatMap((p) => itemsOf.get(p) ?? []);
        const left = await stillThere(db, "planner_items", "id", ids);
        return new Set(pageIds.filter((p) => (itemsOf.get(p) ?? []).some((id) => left.has(id))));
      },
    ),
  );
}

/* ───────────────────────────── flows / carousels / thumbs ───────────────────────────── */

/**
 * Of these flow ids, the ones a Planner "document" card shows. The Planner's New document is an
 * AI Flow document (app/api/planner/doc): the card only holds its flowId, so deleting the flow
 * empties the card — worth saying before it happens.
 */
async function plannerDocFlows(db: Pg, flowIds: string[]): Promise<Set<string>> {
  if (!flowIds.length) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `SELECT DISTINCT COALESCE(p.data->'data'->>'flowId', p.data->>'flowId') AS id
       FROM planner_items p
      WHERE (p.kind = 'doc' OR p.data->'data'->>'kind' = 'doc')
        AND COALESCE(p.data->'data'->>'flowId', p.data->>'flowId') = ANY($1::text[])`,
    [flowIds],
  );
  return new Set(rows.map((r) => r.id));
}

async function selectFlows(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{ id: string; seq: number | null; name: string; property: string | null; updated_at: Date; size: number }>(
    `SELECT id::text AS id, seq, name, property, updated_at, pg_column_size(f.*)::bigint AS size
       FROM flows f WHERE ($1::timestamptz IS NULL OR updated_at < $1::timestamptz)`,
    [beforeParam(env)],
  );
  const kept = rows.filter((r) => rawMatches(r.property, env.property));
  const onBoard = await plannerDocFlows(db, kept.map((r) => r.id));
  const matches: Match[] = [];
  for (const r of kept) {
    matches.push({
      id: r.id,
      label: `${clip(r.name || "Untitled flow")}${r.seq ? ` (#${r.seq})` : ""}${onBoard.has(r.id) ? " · on your Planner" : ""}`,
      date: iso(r.updated_at),
      bytes: await shares.bytes("flows", r.size),
    });
  }
  const notes: string[] = [];
  if (onBoard.size) {
    notes.push(
      `${plural(onBoard.size, "of these is a document", "of these are documents")} on your Planner board. ${onBoard.size === 1 ? "Its card stays on the board and shows" : "Their cards stay on the board and show"} the document as deleted.`,
    );
  }
  const rowSets = (ids: string[]): RowSet[] => [{ table: "flows", idColumn: "id", ids }];
  await attachFiles(db, matches, rowSets(matches.map((m) => m.id)), notes);
  return selection("flows", matches, notes, (step) =>
    applyWithFiles(
      db,
      matches,
      step,
      rowSets,
      async (m) => {
        // As DELETE /api/flow does.
        await deleteFlow(m.id);
        await forgetFlow(m.id);
      },
      (ids) => stillThere(db, "flows", "id", ids),
    ),
  );
}

async function selectCarousels(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{ id: string; seq: number | null; title: string; property: string | null; updated_at: Date; size: number }>(
    `SELECT id::text AS id, seq, title, property, updated_at, pg_column_size(c.*)::bigint AS size
       FROM carousels c WHERE ($1::timestamptz IS NULL OR updated_at < $1::timestamptz)`,
    [beforeParam(env)],
  );
  const matches: Match[] = [];
  for (const r of rows) {
    if (!rawMatches(r.property, env.property)) continue;
    matches.push({
      id: r.id,
      label: `${clip(r.title || "Untitled carousel")}${r.seq ? ` (#${r.seq})` : ""}`,
      date: iso(r.updated_at),
      bytes: await shares.bytes("carousels", r.size),
    });
  }
  const notes: string[] = [];
  const rowSets = (ids: string[]): RowSet[] => [{ table: "carousels", idColumn: "id", ids }];
  await attachFiles(db, matches, rowSets(matches.map((m) => m.id)), notes);
  return selection("carousels", matches, notes, (step) =>
    applyWithFiles(
      db,
      matches,
      step,
      rowSets,
      async (m) => {
        // As DELETE /api/carousels/<id> does.
        await deleteCarousel(m.id);
        await forgetCarousel(m.id);
      },
      (ids) => stillThere(db, "carousels", "id", ids),
    ),
  );
}

async function selectThumbs(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{
    id: string;
    seq: number | null;
    title: string;
    property: string | null;
    updated_at: Date;
    psize: number;
    vsize: number;
    variants: number;
  }>(
    `SELECT p.id::text AS id, p.seq, p.title, p.property, p.updated_at, pg_column_size(p.*)::bigint AS psize,
            (SELECT COALESCE(sum(pg_column_size(v.*)), 0) FROM thumb_variants v WHERE v.project_id = p.id)::bigint AS vsize,
            (SELECT count(*) FROM thumb_variants v WHERE v.project_id = p.id)::int AS variants
       FROM thumb_projects p WHERE ($1::timestamptz IS NULL OR p.updated_at < $1::timestamptz)`,
    [beforeParam(env)],
  );
  const matches: Match[] = [];
  for (const r of rows) {
    if (!rawMatches(r.property, env.property)) continue;
    matches.push({
      id: r.id,
      label: `${clip(r.title || "Untitled thumbnail")}${r.seq ? ` (#${r.seq})` : ""} · ${plural(r.variants, "variant")}`,
      date: iso(r.updated_at),
      bytes: (await shares.bytes("thumb_projects", r.psize)) + (await shares.bytes("thumb_variants", r.vsize)),
    });
  }
  const notes: string[] = [];
  const rowSets = (ids: string[]): RowSet[] => [
    { table: "thumb_projects", idColumn: "id", ids },
    { table: "thumb_variants", idColumn: "project_id", ids },
  ];
  await attachFiles(db, matches, rowSets(matches.map((m) => m.id)), notes);
  return selection("thumbs", matches, notes, (step) =>
    applyWithFiles(
      db,
      matches,
      step,
      rowSets,
      async (m) => {
        // As DELETE /api/thumbs/projects/<id> does; variants go by FK cascade.
        await deleteProject(m.id);
        await forgetThumb(m.id);
      },
      (ids) => stillThere(db, "thumb_projects", "id", ids),
    ),
  );
}

/* ───────────────────────────── X Master ───────────────────────────── */

/** "X Master keeps its data per X profile…" when a website is selected and X rows exist. */
function xScopeNote(env: SelectEnv, skipped: number): string | null {
  if (env.property.all || !skipped) return null;
  return `X Master keeps its data per X profile, not per website, so nothing here belongs to ${env.property.current.label}. Choose All properties to include X Master.`;
}

async function selectXPosts(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{
    id: string;
    handle: string;
    text: string;
    property: string;
    created_at: Date;
    size: number;
    msize: number;
  }>(
    `SELECT x.id, x.handle, x.text, x.property, x.created_at, pg_column_size(x.*)::bigint AS size,
            (SELECT COALESCE(sum(pg_column_size(m.*)), 0) FROM x_post_metrics m WHERE m.post_id = x.id)::bigint AS msize
       FROM x_posts x WHERE ($1::timestamptz IS NULL OR x.created_at < $1::timestamptz)`,
    [beforeParam(env)],
  );
  const matches: Match[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (!rawMatches(r.property, env.property)) {
      skipped++;
      continue;
    }
    matches.push({
      id: `post:${r.id}`,
      label: `@${r.handle} · ${clip(r.text, 80)}`,
      date: iso(r.created_at),
      bytes: (await shares.bytes("x_posts", r.size)) + (await shares.bytes("x_post_metrics", r.msize)),
    });
  }
  // Snapshots whose post is gone (removed accounts and profiles leave them). They belong to no
  // property, so only "all" sweeps them.
  if (env.property.all) {
    const orphans = await db.query<{ post_id: string; n: number; last: Date; size: number }>(
      `SELECT m.post_id, count(*)::int AS n, max(m.captured_at) AS last, sum(pg_column_size(m.*))::bigint AS size
         FROM x_post_metrics m
        WHERE NOT EXISTS (SELECT 1 FROM x_posts p WHERE p.id = m.post_id)
        GROUP BY m.post_id
       HAVING ($1::timestamptz IS NULL OR max(m.captured_at) < $1::timestamptz)`,
      [beforeParam(env)],
    );
    for (const r of orphans.rows) {
      matches.push({
        id: `metrics:${r.post_id}`,
        label: `Engagement snapshots of a post no longer indexed (${r.n})`,
        date: iso(r.last),
        bytes: await shares.bytes("x_post_metrics", r.size),
      });
    }
  }
  const notes = [xScopeNote(env, skipped)].filter((n): n is string => !!n);
  return selection("x_posts", matches, notes, (step) =>
    applyBatches(
      matches,
      step,
      100,
      async (ids) => {
        await deletePosts(ids.filter((id) => id.startsWith("post:")).map((id) => id.slice(5)));
        await deleteOrphanPostMetrics(ids.filter((id) => id.startsWith("metrics:")).map((id) => id.slice(8)));
      },
      async (ids) => {
        const posts = ids.filter((id) => id.startsWith("post:")).map((id) => id.slice(5));
        const orphans = ids.filter((id) => id.startsWith("metrics:")).map((id) => id.slice(8));
        const left = new Set<string>();
        for (const id of await stillThere(db, "x_posts", "id", posts)) left.add(`post:${id}`);
        for (const id of await stillThere(db, "x_post_metrics", "post_id", orphans)) left.add(`metrics:${id}`);
        return left;
      },
    ),
  );
}

async function selectXIdeas(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{ id: string; title: string; property: string; created_at: Date; status: string; size: number }>(
    `SELECT id::text AS id, title, property, created_at, status, pg_column_size(i.*)::bigint AS size
       FROM x_ideas i
      WHERE saved = false AND status <> 'used'
        AND ($1::timestamptz IS NULL OR created_at < $1::timestamptz OR (expires_at IS NOT NULL AND expires_at < now()))`,
    [beforeParam(env)],
  );
  const matches: Match[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (!rawMatches(r.property, env.property)) {
      skipped++;
      continue;
    }
    matches.push({
      id: r.id,
      label: `${r.status === "dismissed" ? "Dismissed · " : ""}${clip(r.title)}`,
      date: iso(r.created_at),
      bytes: await shares.bytes("x_ideas", r.size),
    });
  }
  const notes = [xScopeNote(env, skipped)].filter((n): n is string => !!n);
  return selection("x_ideas", matches, notes, (step) =>
    applyBatches(matches, step, 100, (ids) => deleteUnsavedIdeas(ids), (ids) => stillThere(db, "x_ideas", "id", ids)),
  );
}

/* ───────────────────────────── RSS ───────────────────────────── */

async function selectRss(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  // Same order the reader pages in (lib/trends/rss-store orderBy), so "the newest N" are the
  // N the panel shows first.
  const { rows } = await db.query<{ id: string; title: string; feed: string | null; at: Date | null; size: number }>(
    `SELECT i.id, i.title, f.title AS feed, i.at, i.size
       FROM (SELECT r.id::text AS id, r.feed_id, r.title, COALESCE(r.published_at, r.first_seen_at) AS at,
                    pg_column_size(r.*)::bigint AS size,
                    row_number() OVER (PARTITION BY r.feed_id
                                       ORDER BY COALESCE(r.published_at, r.first_seen_at) DESC, r.first_seen_at DESC, r.id DESC) AS rn
               FROM rss_items r) i
       JOIN rss_feeds f ON f.id = i.feed_id
      WHERE i.rn > $2 AND ($1::timestamptz IS NULL OR i.at < $1::timestamptz)`,
    [beforeParam(env), RSS_KEEP_PER_FEED],
  );
  const matches: Match[] = [];
  for (const r of rows) {
    matches.push({
      id: r.id,
      label: `${clip(r.feed || "Feed", 40)} · ${clip(r.title, 70)}`,
      date: iso(r.at),
      bytes: await shares.bytes("rss_items", r.size),
    });
  }
  return selection("rss_items", matches, [], (step) =>
    applyBatches(matches, step, 200, (ids) => deleteRssItems(ids), (ids) => stillThere(db, "rss_items", "id", ids)),
  );
}

/* ───────────────────────────── Search Console cache ───────────────────────────── */

async function selectGscCache(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  // Which property each report key belongs to: keys carry a hash of the siteUrl, never the URL.
  const sites = await readSites().catch(() => []);
  const siteUrls = new Set(sites.map((s) => s.siteUrl));
  if (!env.property.all && env.property.current.siteUrl) siteUrls.add(env.property.current.siteUrl);
  const siteOf = new Map<string, string>();
  for (const url of siteUrls) siteOf.set(reportKeyPrefix(url), url);
  const prefixOf = (key: string): string => key.slice(0, key.indexOf("-") + 1);
  const owner = (key: string): string | null => siteOf.get(prefixOf(key)) ?? null;
  const inScope = (key: string): boolean => {
    if (env.property.all) return true;
    const url = owner(key);
    // A report of a property that is no longer connected belongs to no current property. The key
    // hashes the raw siteUrl, so this is exactly the picked property, never its domain twin.
    return !!url && rawMatches(url, env.property);
  };

  const items = new Map<string, { last: number; bytes: number }>();
  const { rows } = await db.query<{ key: string; updated_at: Date; size: number }>(
    "SELECT key, updated_at, pg_column_size(g.*)::bigint AS size FROM gsc_store g WHERE key LIKE 'reports/%'",
  );
  for (const r of rows) {
    if (!isDisposableReportKey(r.key) || !inScope(r.key)) continue;
    items.set(r.key, { last: new Date(r.updated_at).getTime(), bytes: await shares.bytes("gsc_store", r.size) });
  }
  // The file fallback (written while the database was down) mirrors the same keys.
  for (const f of await listFiles(reportsDir())) {
    if (f.rel.includes("/")) continue;
    const key = `reports/${f.rel}`;
    if (!isDisposableReportKey(key) || !inScope(key)) continue;
    const item = items.get(key) ?? { last: 0, bytes: 0 };
    item.last = Math.max(item.last, f.mtimeMs);
    item.bytes += f.size;
    items.set(key, item);
  }
  const matches: Match[] = [];
  for (const [key, item] of items) {
    // A key is as old as its newest copy.
    if (env.before && item.last >= env.before.getTime()) continue;
    const url = owner(key);
    const kind = key.slice(prefixOf(key).length).replace(/\.json$/, "");
    matches.push({
      id: key,
      label: `${url ? propertyLabel(url) : "A disconnected property"} · ${kind}`,
      date: new Date(item.last).toISOString(),
      bytes: item.bytes,
    });
  }
  return selection("gsc_cache", matches, [], (step) =>
    applyBatches(
      matches,
      step,
      50,
      (keys) => deleteCachedReports(keys),
      async (keys) => {
        const left = await stillThere(db, "gsc_store", "key", keys);
        for (const key of keys) {
          try {
            await lstat(path.join(reportsDir(), key.slice("reports/".length)));
            left.add(key);
          } catch {
            // file gone (or never there)
          }
        }
        return left;
      },
    ),
  );
}

/* ───────────────────────────── knowledge bases ───────────────────────────── */

async function selectKb(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{ property: string; pages: number; chunks: number; last: Date | null; psize: number; csize: number }>(
    `SELECT p.property, count(*)::int AS pages, max(p.fetched_at) AS last,
            sum(pg_column_size(p.*))::bigint AS psize,
            (SELECT COALESCE(sum(pg_column_size(c.*)), 0) FROM kb_chunks c WHERE c.property = p.property)::bigint AS csize,
            (SELECT count(*) FROM kb_chunks c WHERE c.property = p.property)::int AS chunks
       FROM kb_pages p
      GROUP BY p.property`,
  );
  const matches: Match[] = [];
  for (const r of rows) {
    // Only websites' knowledge bases. A Brain's memory and an X profile's voice index live in
    // the same tables but are not knowledge bases (lib/kb/property isNotSiteKb).
    if (isBrainKbNamespace(r.property) || r.property.startsWith("x:@")) continue;
    if (!rawMatches(r.property, env.property)) continue;
    const last = r.last ? new Date(r.last).getTime() : 0;
    if (env.before && last >= env.before.getTime()) continue;
    matches.push({
      id: r.property,
      label: `${propertyLabel(r.property)} · ${plural(r.pages, "page")}, ${plural(r.chunks, "passage")}`,
      date: last ? new Date(last).toISOString() : undefined,
      bytes: (await shares.bytes("kb_pages", r.psize)) + (await shares.bytes("kb_chunks", r.csize)),
    });
  }
  return selection("kb", matches, [], (step) =>
    applyEach(
      matches,
      step,
      async (m) => {
        // As DELETE /api/kb does: wipe the index (chunks cascade), then forget its syncs.
        await clearKnowledgeBase(m.id);
        await forgetKbSync(m.id);
      },
      (ids) => stillThere(db, "kb_pages", "property", ids),
    ),
  );
}

/* ───────────────────────────── Brain ───────────────────────────── */

/** Activity the user can age out. Notes are theirs to keep; entities go when nothing mentions them. */
const FORGETTABLE_KINDS = BRAIN_RUN_KINDS.filter((k) => k !== "note");

async function selectBrain(env: SelectEnv): Promise<Selection> {
  const db = needDb(env.db);
  const shares = new Shares(db);
  const { rows } = await db.query<{
    id: string;
    kind: string;
    label: string;
    scope: string | null;
    last_seen_at: Date;
    size: number;
    esize: number;
    ksize: number;
  }>(
    `SELECT n.id, n.kind, n.label, n.scope, n.last_seen_at, pg_column_size(n.*)::bigint AS size,
            (SELECT COALESCE(sum(pg_column_size(e.*)), 0) FROM brain_edges e WHERE e.source = n.id OR e.target = n.id)::bigint AS esize,
            (SELECT COALESCE(sum(pg_column_size(p.*)), 0) FROM kb_pages p
              WHERE (p.property = 'brain' OR p.property LIKE 'brain:%') AND p.url = 'brain://' || n.id)::bigint AS ksize
       FROM brain_nodes n
      WHERE n.kind = ANY($1::text[]) AND ($2::timestamptz IS NULL OR n.last_seen_at < $2::timestamptz)`,
    [[...FORGETTABLE_KINDS], beforeParam(env)],
  );
  const matches: Match[] = [];
  let legacy = 0;
  for (const r of rows) {
    if (!scopeMatches(r.scope, env.property)) {
      if (r.scope === null) legacy++;
      continue;
    }
    matches.push({
      id: r.id,
      label: `${(BRAIN_KIND_LABEL as Record<string, string>)[r.kind] ?? r.kind}: ${clip(r.label)}`,
      date: iso(r.last_seen_at),
      bytes:
        (await shares.bytes("brain_nodes", r.size)) +
        (await shares.bytes("brain_edges", r.esize)) +
        (await shares.bytes("kb_pages", r.ksize)),
      tool: r.kind,
    });
  }
  const notes = [legacyNote(legacy, "older Brain entry")].filter((n): n is string => !!n);
  if (matches.length) notes.push("Topics, sites and pages that only this activity mentions are forgotten with it.");
  return selection("brain", matches, notes, (step) =>
    applyEach(
      matches,
      step,
      // forgetNode: the node, its edges (FK cascade), its brain:// KB text, the pre-scope safety
      // copy's matching rows, tombstones for live views, and entities left orphaned.
      async (m) => {
        await forgetNode(m.id);
      },
      (ids) => stillThere(db, "brain_nodes", "id", ids),
    ),
  );
}

export const DB_SELECTORS: Partial<Record<CleanupTargetId, (env: SelectEnv) => Promise<Selection>>> = {
  history: selectHistory,
  planner: selectPlanner,
  flows: selectFlows,
  carousels: selectCarousels,
  thumbs: selectThumbs,
  x_posts: selectXPosts,
  x_ideas: selectXIdeas,
  rss_items: selectRss,
  gsc_cache: selectGscCache,
  kb: selectKb,
  brain: selectBrain,
};
