/**
 * PGlite storage for Query Fan-Out (tables in lib/db/pg.ts migrate, "Query Fan-Out").
 * Server-only.
 *
 *  - fanout_queries: one row per Brain × folded query × engine × the keyword it came from. Filled
 *    when an AI Visibility check with fan-out is saved (./record.ts, one call in the runner), by the
 *    on-demand "get fan-out for a keyword" answers, and once per Brain from the checks already
 *    stored (backfillOnce). It is not tied to aivis_checks, so pruneOldChecks never takes it.
 *  - fanout_answers: the on-demand answers (FanoutAnswer), which the Grounding page reads too.
 *  - fanout_analyses: the Opportunities tab's coverage runs and AI analyses, newest few per Brain.
 *
 * A row counts each source (an AI Visibility run, an on-demand answer) once: the last few source
 * ids are kept on the row, so a task collected twice, or the backfill reading a run the runner
 * already recorded, does not count twice.
 */

import { randomUUID } from "node:crypto";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg, type Pg } from "@/lib/db/pg";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { isBrandState, isEngine, brandOfFacts, type BrandState, type CoverageAnalysis, type FanoutHit, type OpportunityAnalysis } from "./model";
import type { FanoutAnswer, FanoutEngine } from "./types";
import type { CheckFacts } from "@/lib/geo/visibility/types";

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");
const json = <T>(v: unknown, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
};

/** What one stored row may hold, however long the model's query was. */
const QUERY_MAX = 300;
const KEYWORD_MAX = 300;
/** Source ids kept per row: enough to recognise a re-collected task, not a growing list. */
const SRCS_KEPT = 20;
const BATCH = 200;

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

export interface HitInput {
  query: string;
  engine: FanoutEngine;
  keyword: string;
  brand: BrandState;
  kind?: string | null;
}

/**
 * Upsert fan-out queries from one source (`src`: a run id or an answer id). Folded on the query and
 * the keyword; a query equal to its own keyword is not a fan-out. Returns the rows written.
 */
export async function recordHits(scope: string, items: HitInput[], src: string, at: Date = new Date()): Promise<number> {
  const written = await writeHits(await db(), scope, items, src, at);
  if (written) await boundAfterWrite(scope, written);
  return written;
}

/** recordHits without its limit, on a connection that may be in a transaction. */
async function writeHits(client: Pick<Pg, "query">, scope: string, items: HitInput[], src: string, at: Date): Promise<number> {
  const rows = new Map<string, { qkey: string; query: string; engine: FanoutEngine; kwKey: string; keyword: string; brand: BrandState; kind: string | null }>();
  for (const it of items) {
    const query = clip(String(it.query ?? "").replace(/\s+/g, " ").trim(), QUERY_MAX);
    const keyword = clip(String(it.keyword ?? "").replace(/\s+/g, " ").trim(), KEYWORD_MAX);
    const qkey = keywordKey(query);
    const kwKey = keywordKey(keyword);
    if (!qkey || !kwKey || qkey === kwKey || !isEngine(it.engine)) continue;
    // ON CONFLICT cannot touch one row twice in a statement: one entry per key.
    const id = `${qkey}\u0000${it.engine}\u0000${kwKey}`;
    if (!rows.has(id)) rows.set(id, { qkey, query, engine: it.engine, kwKey, keyword, brand: isBrandState(it.brand) ? it.brand : "none", kind: it.kind ? clip(String(it.kind), 40) : null });
  }
  if (!rows.size) return 0;
  const list = [...rows.values()];
  for (let i = 0; i < list.length; i += BATCH) {
    const params: unknown[] = [scope, src, at.toISOString()];
    const values = list.slice(i, i + BATCH).map((r) => {
      const b = params.length;
      params.push(r.qkey, r.query, r.engine, r.kwKey, r.keyword, r.brand, r.kind);
      return `($1, $${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, 1, ARRAY[$2]::text[], $3::timestamptz, $3::timestamptz)`;
    });
    await client.query(
      `INSERT INTO fanout_queries (scope, qkey, query, engine, kw_key, keyword, brand, kind, times, srcs, first_seen, last_seen)
       VALUES ${values.join(",")}
       ON CONFLICT (scope, qkey, engine, kw_key) DO UPDATE SET
         times = fanout_queries.times + CASE WHEN $2 = ANY(fanout_queries.srcs) THEN 0 ELSE 1 END,
         srcs = CASE WHEN $2 = ANY(fanout_queries.srcs) THEN fanout_queries.srcs
                     ELSE (fanout_queries.srcs || $2::text)[greatest(1, cardinality(fanout_queries.srcs) + 2 - ${SRCS_KEPT}):] END,
         brand = CASE WHEN EXCLUDED.last_seen >= fanout_queries.last_seen THEN EXCLUDED.brand ELSE fanout_queries.brand END,
         kind = COALESCE(EXCLUDED.kind, fanout_queries.kind),
         first_seen = LEAST(fanout_queries.first_seen, EXCLUDED.first_seen),
         last_seen = GREATEST(fanout_queries.last_seen, EXCLUDED.last_seen)`,
      params,
    );
  }
  return rows.size;
}

/** Every stored fan-out row of a Brain, newest first. */
export async function listHits(scope: string, limit = ROWS_KEPT + PRUNE_SLACK): Promise<FanoutHit[]> {
  const client = await db();
  const { rows } = await client.query(
    "SELECT qkey, query, engine, kw_key, keyword, brand, kind, times, first_seen, last_seen FROM fanout_queries WHERE scope=$1 ORDER BY last_seen DESC LIMIT $2",
    [scope, limit],
  );
  return rows
    .filter((r) => isEngine(r.engine))
    .map((r) => ({
      qkey: String(r.qkey),
      query: String(r.query),
      engine: r.engine as FanoutEngine,
      kwKey: String(r.kw_key),
      keyword: String(r.keyword),
      brand: isBrandState(r.brand) ? r.brand : "none",
      kind: (r.kind as string | null) ?? null,
      times: Number(r.times) || 1,
      firstSeen: iso(r.first_seen),
      lastSeen: iso(r.last_seen),
    }));
}

/* ───────────────────────────── on-demand answers ───────────────────────────── */

/**
 * Answers kept per Brain, per class: the paid answers (ChatGPT, Gemini, Claude, Perplexity — the ones
 * the Grounding page reads) and the free predicted Google lists are pruned apart, so a run of
 * predicted lists can never push out an answer the user paid for. Each is up to ~10 KB.
 */
export const ANSWERS_KEPT = 1000;
export const PREDICTED_KEPT = 100;

export async function saveFanoutAnswer(answer: FanoutAnswer): Promise<void> {
  const client = await db();
  await insertAnswer(client, answer);
  await pruneAnswers(client, answer);
}

/**
 * Saves a paid answer and its searches together, exactly once: saving it again (an earlier try's outcome
 * may be unknown) changes nothing. The searches are only counted with a new answer, so they can't be
 * counted twice. If only they can't be written, the answer is still saved.
 */
export async function saveAnswerOnce(answer: FanoutAnswer, hits: HitInput[]): Promise<void> {
  const client = await db();
  const tx = await client.connect();
  let written = 0;
  try {
    await tx.query("BEGIN");
    try {
      if (await insertAnswer(tx, answer)) {
        await tx.query("SAVEPOINT searches");
        try {
          written = await writeHits(tx, answer.scope, hits, answer.id, new Date(answer.createdAt));
          await tx.query("RELEASE SAVEPOINT searches");
        } catch (err) {
          written = 0;
          await tx.query("ROLLBACK TO SAVEPOINT searches");
          console.error("[fanout] could not record an answer's searches:", (err as Error)?.message ?? err);
        }
      }
      await tx.query("COMMIT");
    } catch (err) {
      await tx.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  } finally {
    tx.release();
  }
  // It's saved by now: the limits can wait for the next save if one of these fails.
  if (written) await boundAfterWrite(answer.scope, written).catch((err: unknown) => console.error("[fanout] could not limit the searches:", (err as Error)?.message ?? err));
  await pruneAnswers(client, answer).catch((err: unknown) => console.error("[fanout] could not limit the answers:", (err as Error)?.message ?? err));
}

/** Whether it's new. */
async function insertAnswer(client: Pick<Pg, "query">, answer: FanoutAnswer): Promise<boolean> {
  const res = await client.query("INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, data, created_at, run_id) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::timestamptz,$8) ON CONFLICT (id) DO NOTHING", [
    answer.id,
    answer.scope,
    keywordKey(answer.keyword),
    answer.keyword,
    answer.engine,
    JSON.stringify(answer),
    answer.createdAt,
    answer.runId ?? null,
  ]);
  return res.rowCount > 0;
}

/** Keeps the newest. Never drops the one that was just saved: an older one may have waited to be saved again. */
async function pruneAnswers(client: Pick<Pg, "query">, answer: FanoutAnswer): Promise<void> {
  const predicted = answer.engine === "google_predicted";
  const res = await client.query(
    `DELETE FROM fanout_answers WHERE scope=$1 AND id IN (
       SELECT id FROM fanout_answers WHERE scope=$1 AND (engine = 'google_predicted') = $2 ORDER BY created_at DESC OFFSET $3) AND id <> $4`,
    [answer.scope, predicted, predicted ? PREDICTED_KEPT : ANSWERS_KEPT, answer.id],
  );
  // Counted, so the History tab can say older ones were dropped (their searches stay in fanout_queries).
  if (res.rowCount > 0) {
    const col = predicted ? "predicted_dropped" : "answers_dropped";
    await client.query(`INSERT INTO fanout_state (scope, ${col}) VALUES ($1, $2) ON CONFLICT (scope) DO UPDATE SET ${col} = fanout_state.${col} + EXCLUDED.${col}, updated_at = now()`, [answer.scope, res.rowCount]);
  }
}

/** The on-demand answers of a Brain (one keyword's, when given), newest first. The Grounding page reads these. */
export async function listFanoutAnswers(scope: string, keyword?: string): Promise<FanoutAnswer[]> {
  const client = await db();
  const key = keyword ? keywordKey(keyword) : "";
  const { rows } = key
    ? await client.query("SELECT data FROM fanout_answers WHERE scope=$1 AND kw_key=$2 ORDER BY created_at DESC", [scope, key])
    : await client.query("SELECT data FROM fanout_answers WHERE scope=$1 ORDER BY created_at DESC", [scope]);
  return rows.map((r) => json<FanoutAnswer | null>(r.data, null)).filter((a): a is FanoutAnswer => !!a && typeof a.id === "string");
}

/* ───────────────────────────── analyses ───────────────────────────── */

export type AnalysisKind = "coverage" | "opportunities";
export const ANALYSES_KEPT = 5;

export async function saveAnalysis<T extends { id: string; createdAt: string }>(scope: string, kind: AnalysisKind, data: T): Promise<T> {
  const client = await db();
  await client.query("INSERT INTO fanout_analyses (id, scope, kind, data, created_at) VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz) ON CONFLICT (id) DO NOTHING", [data.id, scope, kind, JSON.stringify(data), data.createdAt]);
  await client.query(
    "DELETE FROM fanout_analyses WHERE scope=$1 AND kind=$2 AND id IN (SELECT id FROM fanout_analyses WHERE scope=$1 AND kind=$2 ORDER BY created_at DESC OFFSET $3)",
    [scope, kind, ANALYSES_KEPT],
  );
  return data;
}

export async function latestAnalysis<T>(scope: string, kind: AnalysisKind): Promise<T | null> {
  const client = await db();
  const { rows } = await client.query("SELECT data FROM fanout_analyses WHERE scope=$1 AND kind=$2 ORDER BY created_at DESC LIMIT 1", [scope, kind]);
  return rows[0] ? json<T | null>(rows[0].data, null) : null;
}

/** Whether a coverage run searched this Brain's own site. */
const isOwnCoverage = (scope: string, coverage: CoverageAnalysis): boolean => brainScopeOf(coverage.property) === scope;

/**
 * The Brain's latest coverage, or null when it was searched in another site's knowledge base. An
 * older run with no usable site searched the account's FIRST site and was saved here: those pages
 * are another site's, and must not be shown, or sent to the AI, as this one's.
 */
export async function latestCoverage(scope: string): Promise<CoverageAnalysis | null> {
  const coverage = await latestAnalysis<CoverageAnalysis>(scope, "coverage");
  return coverage && isOwnCoverage(scope, coverage) ? coverage : null;
}

/** The Brain's latest AI analysis, or null when it was made from another site's coverage (above). */
export async function latestOpportunities(scope: string): Promise<OpportunityAnalysis | null> {
  const analysis = await latestAnalysis<OpportunityAnalysis>(scope, "opportunities");
  if (!analysis?.coverageId) return analysis;
  const client = await db();
  const { rows } = await client.query("SELECT data FROM fanout_analyses WHERE scope=$1 AND kind='coverage' AND id=$2", [scope, analysis.coverageId]);
  const from = rows[0] ? json<CoverageAnalysis | null>(rows[0].data, null) : null;
  return from && !isOwnCoverage(scope, from) ? null : analysis;
}

export const newId = (): string => randomUUID();

/* ───────────────────────────── the per-Brain bound ───────────────────────────── */

/**
 * Fan-out rows kept per Brain (one row = query × engine × keyword). Past it, the rows least recently
 * seen — and of those the least seen — go first: a site checking tens of thousands of keywords on
 * every platform would otherwise grow the table without end. The page says how many were dropped.
 */
export const ROWS_KEPT = 50_000;
/** Rows over the bound before a prune runs (pruning on every check's write would cost a count each). */
const PRUNE_SLACK = 2_000;
/** Rows one prune deletes at most: a Brain far over the bound (rows from before it) is trimmed over several writes, each short. */
const PRUNE_MAX = 5_000;

type BoundG = typeof globalThis & { __rnFanoutRowCount?: Map<string, number> };
const rowCounts = (): Map<string, number> => ((globalThis as BoundG).__rnFanoutRowCount ??= new Map());

/** Rows of a Brain, counted (and remembered, so later writes only add to it). */
async function rowCount(client: Pg, scope: string): Promise<number> {
  const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM fanout_queries WHERE scope=$1", [scope]);
  const n = Number(rows[0]?.n ?? 0);
  rowCounts().set(scope, n);
  return n;
}

/**
 * Bring a Brain's rows toward `max`: the least recently seen (then least seen) go, at most PRUNE_MAX
 * per call so no request waits on a huge delete. Returns how many went.
 */
export async function enforceBound(scope: string, max = ROWS_KEPT): Promise<number> {
  const client = await db();
  const n = await rowCount(client, scope);
  if (n <= max) return 0;
  const res = await client.query(
    `DELETE FROM fanout_queries WHERE ctid IN (
       SELECT ctid FROM fanout_queries WHERE scope=$1 ORDER BY last_seen ASC, times ASC LIMIT $2)`,
    [scope, Math.min(n - max, PRUNE_MAX)],
  );
  const gone = res.rowCount;
  rowCounts().set(scope, n - gone);
  await client.query(
    `INSERT INTO fanout_state (scope, pruned, pruned_at) VALUES ($1, $2, now())
     ON CONFLICT (scope) DO UPDATE SET pruned = fanout_state.pruned + EXCLUDED.pruned, pruned_at = now(), updated_at = now()`,
    [scope, gone],
  );
  return gone;
}

/** After a write: prune once the Brain is past the bound by more than the slack. */
async function boundAfterWrite(scope: string, written: number): Promise<void> {
  const known = rowCounts().get(scope);
  if (known === undefined) {
    const client = await db();
    if ((await rowCount(client, scope)) > ROWS_KEPT + PRUNE_SLACK) await enforceBound(scope);
    return;
  }
  rowCounts().set(scope, known + written);
  if (known + written > ROWS_KEPT + PRUNE_SLACK) await enforceBound(scope);
}

/** Rows the bound has dropped for a Brain (0 when none). */
export async function prunedCount(scope: string): Promise<number> {
  const client = await db();
  const { rows } = await client.query<{ pruned: number }>("SELECT pruned FROM fanout_state WHERE scope=$1", [scope]);
  return Number(rows[0]?.pruned ?? 0);
}

/** count, newest sighting and summed sightings: changes whenever a row is written or pruned (the table cache's key). */
export async function hitsVersion(scope: string): Promise<string> {
  const client = await db();
  const { rows } = await client.query<{ n: number; m: unknown; t: string | null }>(
    "SELECT count(*)::int AS n, max(last_seen) AS m, COALESCE(sum(times), 0)::text AS t FROM fanout_queries WHERE scope=$1",
    [scope],
  );
  return `${rows[0]?.n ?? 0}:${iso(rows[0]?.m)}:${rows[0]?.t ?? 0}`;
}

/* ───────────────────────────── the one-time backfill, in short steps ───────────────────────────── */

export interface BackfillState {
  done: boolean;
  /** Stored checks with fan-out read so far, of `total` (null until counted). */
  processed: number;
  total: number | null;
}

/** Checks read per query of a step; a step reads batches until its time is up. */
const BACKFILL_BATCH = 150;
/** One step's time: a request that drives the backfill answers within about a second. */
export const BACKFILL_STEP_MS = 600;

type BackfillG = typeof globalThis & { __rnFanoutBackfill?: Map<string, Promise<BackfillState>> };
const running = (): Map<string, Promise<BackfillState>> => ((globalThis as BackfillG).__rnFanoutBackfill ??= new Map());

/** Where a Brain's backfill stands, read only (no step taken). */
export async function backfillStatus(scope: string): Promise<BackfillState> {
  const client = await db();
  const done = await client.query("SELECT 1 FROM fanout_backfill WHERE scope=$1", [scope]);
  const { rows } = await client.query<{ bf_done: number; bf_total: number | null }>("SELECT bf_done, bf_total FROM fanout_state WHERE scope=$1", [scope]);
  return { done: done.rows.length > 0, processed: Number(rows[0]?.bf_done ?? 0), total: rows[0]?.bf_total == null ? null : Number(rows[0].bf_total) };
}

/**
 * One step of reading the fan-out of every AI Visibility check already stored for this Brain's own
 * site into fanout_queries — so a user who checked keywords before this release sees their queries.
 * Runs in order (oldest run first, so each row ends with the newest answer's brand state), from where
 * the last step stopped (fanout_state), for about `budgetMs`; then the next request takes the next
 * step. One step at a time per Brain: a second caller waits for the running step instead of racing
 * it. Rows are counted once per run (store recordHits), so even a repeated step counts nothing twice.
 * Competitor sets are left out: their brand state is the competitor's, not the user's.
 */
export function backfillStep(scope: string, budgetMs = BACKFILL_STEP_MS): Promise<BackfillState> {
  const busy = running().get(scope);
  if (busy) return busy;
  const p = stepOnce(scope, budgetMs).finally(() => running().delete(scope));
  running().set(scope, p);
  return p;
}

/** Steps until done (chat tools and the coverage search, which read the whole table). */
export async function backfillAll(scope: string): Promise<BackfillState> {
  let st = await backfillStep(scope, 5_000);
  for (let i = 0; !st.done && i < 1_000; i++) st = await backfillStep(scope, 5_000);
  return st;
}

/** Kept for callers of the first version: the whole backfill, in steps. */
export async function backfillOnce(scope: string): Promise<{ ran: boolean; rows: number }> {
  const before = await backfillStatus(scope);
  if (before.done) return { ran: false, rows: 0 };
  const after = await backfillAll(scope);
  return { ran: true, rows: after.processed - before.processed };
}

async function stepOnce(scope: string, budgetMs: number): Promise<BackfillState> {
  const client = await db();
  const done = await client.query("SELECT 1 FROM fanout_backfill WHERE scope=$1", [scope]);
  if (done.rows.length) return { ...(await backfillStatus(scope)), done: true };
  const started = Date.now();
  const stateSql = "SELECT bf_run_at::text AS bf_run_at, bf_run, bf_platform, bf_key, bf_done, bf_total FROM fanout_state WHERE scope=$1";
  let { rows: st } = await client.query<Record<string, unknown>>(stateSql, [scope]);
  if (!st[0] || st[0].bf_total == null) {
    // Counted once, at the start: the progress the page shows.
    const { rows: c } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM aivis_checks c JOIN aivis_runs r ON r.id = c.run_id JOIN aivis_sets s ON s.id = r.set_id
        WHERE r.scope=$1 AND s.own AND c.status='done' AND c.facts ? 'f'`,
      [scope],
    );
    await client.query(
      `INSERT INTO fanout_state (scope, bf_total) VALUES ($1, $2) ON CONFLICT (scope) DO UPDATE SET bf_total = EXCLUDED.bf_total, updated_at = now()`,
      [scope, Number(c[0]?.n ?? 0)],
    );
    st = (await client.query<Record<string, unknown>>(stateSql, [scope])).rows;
  }
  // Timestamps travel as Postgres text, never through a JS Date: a Date keeps milliseconds, the column
  // microseconds, and a cursor rounded down would read its own run again as "the next one".
  let cur = { runAt: st[0].bf_run_at ? String(st[0].bf_run_at) : null, run: String(st[0].bf_run ?? ""), platform: String(st[0].bf_platform ?? ""), key: String(st[0].bf_key ?? "") };
  let processed = Number(st[0].bf_done ?? 0);
  const total = st[0].bf_total == null ? null : Number(st[0].bf_total);

  // At least one batch per step, however short the budget: every step moves the copy on.
  let read = false;
  while (!read || Date.now() - started < budgetMs) {
    // The run in progress, or the next one (oldest first).
    const { rows: runs } = await client.query<{ id: string; set_id: string; created_at: unknown }>(
      cur.run
        ? `SELECT r.id, r.set_id, r.created_at::text AS created_at FROM aivis_runs r JOIN aivis_sets s ON s.id = r.set_id
            WHERE r.scope=$1 AND s.own AND (r.created_at, r.id) >= ($2::timestamptz, $3) ORDER BY r.created_at, r.id LIMIT 1`
        : `SELECT r.id, r.set_id, r.created_at::text AS created_at FROM aivis_runs r JOIN aivis_sets s ON s.id = r.set_id
            WHERE r.scope=$1 AND s.own ORDER BY r.created_at, r.id LIMIT 1`,
      cur.run ? [scope, cur.runAt, cur.run] : [scope],
    );
    const run = runs[0];
    if (!run) {
      await client.query("INSERT INTO fanout_backfill (scope) VALUES ($1) ON CONFLICT (scope) DO NOTHING", [scope]);
      await saveCursor(client, scope, cur, processed);
      return { done: true, processed, total };
    }
    const sameRun = run.id === cur.run;
    const { rows: checks } = await client.query<{ platform: string; key: string; facts: unknown; done_at: unknown }>(
      `SELECT platform, key, facts, done_at FROM aivis_checks
        WHERE run_id=$1 AND (platform, key) > ($2, $3) AND status='done' AND facts ? 'f'
        ORDER BY platform, key LIMIT $4`,
      [run.id, sameRun ? cur.platform : "", sameRun ? cur.key : "", BACKFILL_BATCH],
    );
    if (!checks.length) {
      // This run is read: the next one starts after it.
      const { rows: nxt } = await client.query<{ id: string; created_at: unknown }>(
        `SELECT r.id, r.created_at::text AS created_at FROM aivis_runs r JOIN aivis_sets s ON s.id = r.set_id
          WHERE r.scope=$1 AND s.own AND (r.created_at, r.id) > ($2::timestamptz, $3) ORDER BY r.created_at, r.id LIMIT 1`,
        [scope, String(run.created_at), run.id],
      );
      if (!nxt[0]) {
        await client.query("INSERT INTO fanout_backfill (scope) VALUES ($1) ON CONFLICT (scope) DO NOTHING", [scope]);
        await saveCursor(client, scope, { runAt: String(run.created_at), run: run.id, platform: "", key: "" }, processed);
        return { done: true, processed, total };
      }
      cur = { runAt: String(nxt[0].created_at), run: nxt[0].id, platform: "", key: "" };
      continue;
    }
    const keys = checks.map((c) => String(c.key));
    const { rows: names } = await client.query<{ key: string; keyword: string }>("SELECT key, keyword FROM aivis_keywords WHERE set_id=$1 AND key = ANY($2::text[])", [run.set_id, keys]);
    const nameOf = new Map(names.map((n) => [String(n.key), String(n.keyword)] as const));
    const items: HitInput[] = [];
    let newest = 0;
    for (const c of checks) {
      const engine = engineOfPlatform(String(c.platform));
      const facts = json<CheckFacts | null>(c.facts, null);
      if (!engine || !facts?.f?.length) continue;
      const keyword = nameOf.get(String(c.key)) ?? String(c.key);
      for (const q of facts.f) items.push({ query: q, engine, keyword, brand: brandOfFacts(facts) });
      newest = Math.max(newest, c.done_at ? Date.parse(iso(c.done_at)) : 0);
    }
    // One write per batch, all of one run (its own source id): a run's checks are distinct keyword ×
    // platform pairs, so nothing in the batch collides, and the run counts once per row.
    await recordHits(scope, items, run.id, newest ? new Date(newest) : new Date(Date.parse(String(run.created_at).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) || Date.now()));
    processed += checks.length;
    read = true;
    const last = checks[checks.length - 1];
    cur = { runAt: String(run.created_at), run: run.id, platform: String(last.platform), key: String(last.key) };
    await saveCursor(client, scope, cur, processed);
  }
  return { done: false, processed, total };
}

async function saveCursor(client: Pg, scope: string, cur: { runAt: string | null; run: string; platform: string; key: string }, processed: number): Promise<void> {
  await client.query(
    `UPDATE fanout_state SET bf_run_at=$2::timestamptz, bf_run=$3, bf_platform=$4, bf_key=$5, bf_done=$6, updated_at=now() WHERE scope=$1`,
    [scope, cur.runAt, cur.run, cur.platform, cur.key, processed],
  );
}

/** The fan-out engine behind an AI Visibility platform (Google's platforms give none). */
export function engineOfPlatform(platform: string): FanoutEngine | null {
  return platform === "chatgpt" || platform === "gemini" || platform === "claude" || platform === "perplexity" ? platform : null;
}
