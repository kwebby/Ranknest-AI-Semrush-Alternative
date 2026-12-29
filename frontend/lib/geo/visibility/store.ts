/**
 * PGlite storage for AI Visibility tracking (tables in lib/db/pg.ts migrate, "AI Visibility
 * tracking"). Server-only.
 *
 * Every DataForSEO task id is written here the moment task_post returns it, and every check moves
 * through pending → posting → posted → done | failed in place, so the runner can stop at any point
 * (the app closed, a restart) and pick up from the table: posted tasks are collected again from
 * DataForSEO (results are kept 30 days), and a POST that was in flight when the app died is found
 * again by its tag. Only the parsed facts of an answer are kept (CheckFacts), never the answer.
 *
 * Old runs keep their summary (the trend) but lose their per-check rows past the newest
 * KEEP_RUNS_WITH_CHECKS of a set: a 50,000-keyword run holds 200,000 rows.
 */

import { randomUUID } from "node:crypto";
import { pg, type Pg } from "@/lib/db/pg";
import type {
  CheckFacts,
  CheckState,
  KeywordFilter,
  KeywordSource,
  RunStatus,
  RunSummary,
  Selection,
  VisKeyword,
  VisPlatform,
  VisQueue,
  VisRun,
  VisSet,
} from "./types";
import { DEFAULT_SELECTION } from "./types";

export const KEEP_RUNS_WITH_CHECKS = 3;

/**
 * pending → posting (tagged, POST in flight) → posted (task id saved) → done | failed.
 * skipped: a language the platform does not answer in. cancelled: Stop came first.
 * unconfirmed: sent with no clear answer (the app closed, or the reply was lost), and not listed as
 * finished since. It may be running, and may have been charged. If it's listed later, it's still
 * collected. Continue looks once more, then sends it again.
 */
export type CheckStatus = "pending" | "posting" | "posted" | "done" | "failed" | "skipped" | "cancelled" | "unconfirmed";

/** The set already has a run that is sending, collecting, stopping or paused. */
export class RunActiveError extends Error {
  constructor() {
    super("run_active");
  }
}

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

/**
 * What's saved, or db_unavailable (503, try again) when it can't be read. What's found decides what is
 * paid for and shown, so a lookup that failed never means nothing is saved. The database's own error is
 * only logged: it can hold SQL.
 */
export async function lookUp<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    console.error("[aivis] couldn't read what's saved:", String((err as Error)?.message ?? err).slice(0, 200));
    throw new Error("db_unavailable");
  }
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
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

/* ───────────────────────────── sets ───────────────────────────── */

type SetRow = Record<string, unknown>;

async function setFromRow(row: SetRow, client: Pg): Promise<VisSet> {
  const { rows } = await client.query<{ count: string; branded: string }>(
    "SELECT count(*)::text AS count, count(*) FILTER (WHERE branded)::text AS branded FROM aivis_keywords WHERE set_id=$1",
    [row.id],
  );
  const bySource: Partial<Record<KeywordSource, number>> = {};
  const src = await client.query<{ source: string; n: string }>(
    "SELECT s AS source, count(*)::text AS n FROM aivis_keywords, jsonb_array_elements_text(sources) AS s WHERE set_id=$1 GROUP BY s",
    [row.id],
  );
  for (const r of src.rows) bySource[r.source as KeywordSource] = Number(r.n);
  return {
    id: String(row.id),
    scope: String(row.scope ?? ""),
    target: String(row.target),
    own: !!row.own,
    brand: String(row.brand ?? ""),
    brandTerms: json<string[]>(row.brand_terms, []),
    count: Number(rows[0]?.count ?? 0),
    bySource,
    branded: Number(rows[0]?.branded ?? 0),
    gscRange: json<VisSet["gscRange"]>(row.gsc_range, null),
    selection: { ...DEFAULT_SELECTION, ...json<Partial<Selection>>(row.selection, {}) },
    filter: json<KeywordFilter>(row.filter, {}),
    labsTotal: numOrNull(row.labs_total),
    labsFetched: numOrNull(row.labs_fetched),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function getSet(scope: string, target: string): Promise<VisSet | null> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_sets WHERE scope=$1 AND target=$2", [scope, target]);
  return rows[0] ? setFromRow(rows[0], client) : null;
}

export async function getSetById(id: string): Promise<VisSet | null> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_sets WHERE id=$1", [id]);
  return rows[0] ? setFromRow(rows[0], client) : null;
}

/** Every set of a Brain (the property's own and its competitors'), newest first. */
export async function listSets(scope: string): Promise<VisSet[]> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_sets WHERE scope=$1 ORDER BY own DESC, updated_at DESC", [scope]);
  const out: VisSet[] = [];
  for (const row of rows) out.push(await setFromRow(row, client));
  return out;
}

/** The set for this Brain and target, created on first use. */
export async function ensureSet(input: { scope: string; target: string; own: boolean; brand: string }): Promise<VisSet> {
  const client = await db();
  await client.query(
    `INSERT INTO aivis_sets (id, scope, target, own, brand) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (scope, target) DO UPDATE SET own = EXCLUDED.own OR aivis_sets.own`,
    [randomUUID(), input.scope, input.target, input.own, input.brand],
  );
  return (await getSet(input.scope, input.target))!;
}

export async function updateSet(
  id: string,
  patch: Partial<{ brand: string; brandTerms: string[]; gscRange: VisSet["gscRange"]; selection: Selection; filter: KeywordFilter; labsTotal: number | null; labsFetched: number | null }>,
): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  const add = (col: string, value: unknown) => {
    params.push(value);
    sets.push(`${col}=$${params.length}`);
  };
  if (patch.brand != null) add("brand", patch.brand);
  if (patch.brandTerms) add("brand_terms", JSON.stringify(patch.brandTerms));
  if (patch.gscRange !== undefined) add("gsc_range", patch.gscRange ? JSON.stringify(patch.gscRange) : null);
  if (patch.selection) add("selection", JSON.stringify(patch.selection));
  if (patch.filter) add("filter", JSON.stringify(patch.filter));
  if (patch.labsTotal !== undefined) add("labs_total", patch.labsTotal);
  if (patch.labsFetched !== undefined) add("labs_fetched", patch.labsFetched);
  if (!sets.length) return;
  const client = await db();
  await client.query(`UPDATE aivis_sets SET ${sets.join(", ")}, updated_at=now() WHERE id=$1`, params);
}

/* ───────────────────────────── keywords ───────────────────────────── */

const KEYWORD_COLS = ["set_id", "key", "keyword", "sources", "branded", "lang", "impressions", "clicks", "position", "checked_impressions", "volume", "rank", "url", "aio_cited", "gsc_stale"];
const BATCH = 400;

const int = (v: number | null): number | null => (v == null || !Number.isFinite(v) ? null : Math.round(v));

/** Upsert keyword rows (the whole merged row: the caller merged sources already). */
export async function saveKeywords(setId: string, rows: VisKeyword[]): Promise<void> {
  if (!rows.length) return;
  const client = await db();
  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    const params: unknown[] = [];
    const values = slice.map((r) => {
      const base = params.length;
      params.push(
        setId,
        r.key,
        r.keyword,
        JSON.stringify(r.sources),
        r.branded,
        r.lang,
        int(r.impressions),
        int(r.clicks),
        r.position,
        int(r.checkedImpressions),
        int(r.volume),
        int(r.rank),
        r.url,
        r.aioCited,
        !!r.gscStale,
      );
      return `(${KEYWORD_COLS.map((_, j) => `$${base + j + 1}`).join(",")})`;
    });
    await client.query(
      `INSERT INTO aivis_keywords (${KEYWORD_COLS.join(",")}) VALUES ${values.join(",")}
       ON CONFLICT (set_id, key) DO UPDATE SET keyword=EXCLUDED.keyword, sources=EXCLUDED.sources, branded=EXCLUDED.branded,
         lang=EXCLUDED.lang, impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks, position=EXCLUDED.position,
         checked_impressions=EXCLUDED.checked_impressions, volume=EXCLUDED.volume, rank=EXCLUDED.rank, url=EXCLUDED.url,
         aio_cited=EXCLUDED.aio_cited, gsc_stale=EXCLUDED.gsc_stale`,
      params,
    );
  }
  await client.query("UPDATE aivis_sets SET updated_at=now() WHERE id=$1", [setId]);
}

const toKeyword = (r: Record<string, unknown>): VisKeyword => ({
  key: String(r.key),
  keyword: String(r.keyword),
  sources: json<KeywordSource[]>(r.sources, []),
  branded: !!r.branded,
  lang: (r.lang as string | null) ?? null,
  impressions: numOrNull(r.impressions),
  clicks: numOrNull(r.clicks),
  position: numOrNull(r.position),
  checkedImpressions: numOrNull(r.checked_impressions),
  volume: numOrNull(r.volume),
  rank: numOrNull(r.rank),
  url: (r.url as string | null) ?? null,
  aioCited: r.aio_cited == null ? null : !!r.aio_cited,
  ...(r.gsc_stale ? { gscStale: true } : {}),
  // Results saved per platform (./findings); not in KEYWORD_COLS, so saveKeywords never resets them.
  ...(r.checked_on !== undefined ? { checkedOn: checkedOnOf(r.checked_on), checkedAt: r.checked_at ? iso(r.checked_at) : null } : {}),
});

const checkedOnOf = (v: unknown): Partial<Record<VisPlatform, string>> => {
  const out: Partial<Record<VisPlatform, string>> = {};
  for (const [p, at] of Object.entries(json<Record<string, unknown>>(v, {}) ?? {})) if (at) out[p as VisPlatform] = iso(at);
  return out;
};

/** Every keyword of a set, in the order they were added. */
export async function loadKeywords(setId: string): Promise<VisKeyword[]> {
  const client = await db();
  const { rows } = await client.query(`SELECT ${KEYWORD_COLS.slice(1).join(",")}, checked_on, checked_at FROM aivis_keywords WHERE set_id=$1 ORDER BY seq`, [setId]);
  return rows.map(toKeyword);
}

export async function deleteKeywords(setId: string, keys: string[]): Promise<number> {
  if (!keys.length) return 0;
  const client = await db();
  const res = await client.query("DELETE FROM aivis_keywords WHERE set_id=$1 AND key = ANY($2::text[])", [setId, keys]);
  return res.rowCount;
}

/** "Impressions when last checked", for "re-check keywords whose impressions changed". */
export async function markChecked(setId: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const client = await db();
  for (let i = 0; i < keys.length; i += 5000) {
    await client.query("UPDATE aivis_keywords SET checked_impressions = COALESCE(impressions, 0) WHERE set_id=$1 AND key = ANY($2::text[])", [
      setId,
      keys.slice(i, i + 5000),
    ]);
  }
}

/* ───────────────────────────── runs ───────────────────────────── */

const toRun = (r: Record<string, unknown>, counts?: Record<string, number>): VisRun => {
  let c = counts ?? {};
  // A pruned run has no check rows left: its counts and cost live on in the saved summary.
  const saved = json<RunSummary | null>(r.summary, null)?.counts;
  if (saved && !Object.keys(c).some((k) => k !== "cost")) {
    // saved.cost is run.cost, which already holds extra_cost: take it out again (added back below).
    c = { done: saved.done - saved.failed, failed: saved.failed, skipped: saved.skipped, cost: saved.cost - Number(r.extra_cost ?? 0), pending: Math.max(0, saved.total - saved.done) };
  }
  const total = (c.pending ?? 0) + (c.posting ?? 0) + (c.posted ?? 0) + (c.done ?? 0) + (c.failed ?? 0) + (c.unconfirmed ?? 0);
  return {
    id: String(r.id),
    setId: String(r.set_id),
    scope: String(r.scope ?? ""),
    target: String(r.target),
    brand: String(r.brand ?? ""),
    status: String(r.status) as RunStatus,
    queue: (String(r.queue) === "priority" ? "priority" : "standard") as VisQueue,
    platforms: json<VisPlatform[]>(r.platforms, []),
    locationName: String(r.location_name ?? ""),
    languageCode: String(r.language_code ?? ""),
    kind: r.kind === "changed" ? "changed" : "all",
    keywordCount: Number(r.keyword_count ?? 0),
    total: total,
    done: (c.done ?? 0) + (c.failed ?? 0),
    failed: c.failed ?? 0,
    skipped: (c.skipped ?? 0) + (c.cancelled ?? 0),
    unconfirmed: c.unconfirmed ?? 0,
    estimate: Number(r.estimate ?? 0),
    // What the checks were charged plus what the run spent before them (a Labs keyword list).
    cost: Math.round((Number(c.cost ?? 0) + Number(r.extra_cost ?? 0)) * 1e6) / 1e6,
    error: (r.error as string | null) ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    finishedAt: r.finished_at ? iso(r.finished_at) : null,
  };
};

/** How many checks of a run are in each status, and what DataForSEO charged so far. */
export async function runCounts(runId: string): Promise<Record<string, number>> {
  const client = await db();
  const { rows } = await client.query<{ status: string; n: string; cost: string }>(
    "SELECT status, count(*)::text AS n, COALESCE(sum(cost),0)::text AS cost FROM aivis_checks WHERE run_id=$1 GROUP BY status",
    [runId],
  );
  const out: Record<string, number> = { cost: 0 };
  for (const r of rows) {
    out[r.status] = Number(r.n);
    out.cost += Number(r.cost);
  }
  out.cost = Math.round(out.cost * 1e6) / 1e6;
  return out;
}

export async function getRun(id: string): Promise<VisRun | null> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_runs WHERE id=$1", [id]);
  if (!rows[0]) return null;
  return toRun(rows[0], await runCounts(id));
}

export async function getRunRow(id: string): Promise<(VisRun & { models: Record<string, string>; summary: RunSummary | null }) | null> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_runs WHERE id=$1", [id]);
  if (!rows[0]) return null;
  return { ...toRun(rows[0], await runCounts(id)), models: json<Record<string, string>>(rows[0].models, {}), summary: json<RunSummary | null>(rows[0].summary, null) };
}

/** A set's runs, newest first (with their saved summaries, for the trend). */
export async function listRuns(setId: string, limit = 50): Promise<(VisRun & { summary: RunSummary | null })[]> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_runs WHERE set_id=$1 ORDER BY created_at DESC LIMIT $2", [setId, limit]);
  const out: (VisRun & { summary: RunSummary | null })[] = [];
  for (const row of rows) out.push({ ...toRun(row, await runCounts(String(row.id))), summary: json<RunSummary | null>(row.summary, null) });
  return out;
}

/**
 * Runs the app was in the middle of (to resume after a restart): sending, collecting or stopping —
 * and paused or refused runs that still have checks out at DataForSEO, which are collected (free).
 */
export async function unfinishedRuns(): Promise<string[]> {
  const client = await db();
  const { rows } = await client.query<{ id: string }>(
    `SELECT r.id FROM aivis_runs r WHERE r.status IN ('posting','running','stopping')
       OR (r.status IN ('paused','error') AND EXISTS (SELECT 1 FROM aivis_checks c WHERE c.run_id = r.id AND c.status IN ('posting','posted')))
     ORDER BY r.created_at`,
  );
  return rows.map((r) => r.id);
}

/** The set's active run (sending, collecting, stopping or paused), if any. */
export async function activeRunOf(setId: string): Promise<string | null> {
  const client = await db();
  const { rows } = await client.query<{ id: string }>("SELECT id FROM aivis_runs WHERE set_id=$1 AND status IN ('posting','running','stopping','paused') LIMIT 1", [setId]);
  return rows[0]?.id ?? null;
}

/** Raise a run's approved total (Continue after the budget guard paused it, with the user's yes). */
export async function setRunEstimate(id: string, estimate: number): Promise<void> {
  const client = await db();
  await client.query("UPDATE aivis_runs SET estimate=$2, error=NULL, updated_at=now() WHERE id=$1", [id, estimate]);
}

export async function clearRunError(id: string): Promise<void> {
  const client = await db();
  await client.query("UPDATE aivis_runs SET error=NULL, updated_at=now() WHERE id=$1", [id]);
}

export async function setRunStatus(id: string, status: RunStatus, extra: { error?: string | null; finished?: boolean; summary?: RunSummary | null } = {}): Promise<void> {
  const client = await db();
  await client.query(
    `UPDATE aivis_runs SET status=$2, error=COALESCE($3, error), updated_at=now(),
       finished_at = CASE WHEN $4 THEN now() ELSE finished_at END,
       summary = COALESCE($5::jsonb, summary)
     WHERE id=$1`,
    [id, status, extra.error ?? null, !!extra.finished, extra.summary ? JSON.stringify(extra.summary) : null],
  );
}

export async function saveRunSummary(id: string, summary: RunSummary): Promise<void> {
  const client = await db();
  await client.query("UPDATE aivis_runs SET summary=$2::jsonb, updated_at=now() WHERE id=$1", [id, JSON.stringify(summary)]);
}

export interface NewCheck {
  platform: VisPlatform;
  key: string;
  /** 'skipped' for a language the platform does not answer in (never sent, never charged). */
  status: "pending" | "skipped";
  error?: string;
}

/** Create a run and all its check rows in one transaction. */
export async function createRun(input: {
  setId: string;
  scope: string;
  target: string;
  brand: string;
  queue: VisQueue;
  platforms: VisPlatform[];
  locationName: string;
  languageCode: string;
  kind: "all" | "changed";
  keywordCount: number;
  estimate: number;
  /** Spent for this run before its checks (the Labs keyword list), as DataForSEO reported it. */
  extraCost?: number;
  models: Record<string, string>;
  checks: NewCheck[];
}): Promise<string> {
  const id = randomUUID();
  const client = await db();
  const tx = await client.connect();
  try {
    await tx.query("BEGIN");
    await tx.query(
      `INSERT INTO aivis_runs (id, set_id, scope, target, brand, status, queue, platforms, location_name, language_code, kind, keyword_count, estimate, extra_cost, models)
       VALUES ($1,$2,$3,$4,$5,'posting',$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, input.setId, input.scope, input.target, input.brand, input.queue, JSON.stringify(input.platforms), input.locationName, input.languageCode, input.kind, input.keywordCount, input.estimate, input.extraCost ?? 0, JSON.stringify(input.models)],
    );
    for (let i = 0; i < input.checks.length; i += 1000) {
      const slice = input.checks.slice(i, i + 1000);
      const params: unknown[] = [id];
      const values = slice.map((c) => {
        params.push(c.platform, c.key, c.status, c.error ?? null, c.status === "skipped" ? STATE_SKIPPED : null);
        const b = params.length;
        return `($1,$${b - 4},$${b - 3},$${b - 2},$${b - 1},$${b})`;
      });
      await tx.query(`INSERT INTO aivis_checks (run_id, platform, key, status, error, state) VALUES ${values.join(",")}`, params);
    }
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK").catch(() => undefined);
    // idx_aivis_runs_one_active: another start won the race for this set.
    if (/idx_aivis_runs_one_active|duplicate key/i.test(String((err as Error)?.message ?? err))) throw new RunActiveError();
    throw err;
  } finally {
    tx.release();
  }
  return id;
}

const STATE_SKIPPED = -2;

/* ───────────────────────────── checks (the runner's side) ───────────────────────────── */

export interface CheckRow {
  platform: VisPlatform;
  key: string;
  status: CheckStatus;
  tag: string | null;
  taskId: string | null;
  postedAt: string | null;
}

const toCheck = (r: Record<string, unknown>): CheckRow => ({
  platform: r.platform as VisPlatform,
  key: String(r.key),
  status: r.status as CheckStatus,
  tag: (r.tag as string | null) ?? null,
  taskId: (r.task_id as string | null) ?? null,
  postedAt: r.posted_at ? iso(r.posted_at) : null,
});

/**
 * The next checks to send for a platform (with their keyword text), in the plan's own "Top" order
 * (keywords.ts byTop): a Stop or a pause leaves the lowest-priority keywords unsent, not the ones that
 * sort last alphabetically.
 */
export async function pendingChecks(runId: string, platform: VisPlatform, limit: number): Promise<(CheckRow & { keyword: string })[]> {
  const client = await db();
  const { rows } = await client.query(
    `SELECT c.*, k.keyword FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id
       LEFT JOIN aivis_keywords k ON k.set_id=r.set_id AND k.key=c.key
     WHERE c.run_id=$1 AND c.platform=$2 AND c.status='pending'
     ORDER BY k.gsc_stale NULLS LAST, k.impressions DESC NULLS LAST, k.volume DESC NULLS LAST, k.clicks DESC NULLS LAST, k.seq NULLS LAST, c.key LIMIT $3`,
    [runId, platform, limit],
  );
  return rows.map((r) => ({ ...toCheck(r), keyword: String(r.keyword ?? r.key) }));
}

/**
 * Before a POST: the checks it carries get their tags, so a crash mid-POST can find them again.
 * Only rows still pending move (a Stop that cancelled them in between wins); the keys returned are
 * the ones that did — post exactly those.
 */
export async function markPosting(runId: string, platform: VisPlatform, tagged: { key: string; tag: string }[]): Promise<string[]> {
  if (!tagged.length) return [];
  const client = await db();
  const params: unknown[] = [runId, platform];
  const values = tagged.map((t) => {
    params.push(t.key, t.tag);
    return `($${params.length - 1}::text, $${params.length}::text)`;
  });
  const { rows } = await client.query<{ key: string }>(
    `UPDATE aivis_checks c SET status='posting', tag=v.tag FROM (VALUES ${values.join(",")}) AS v(key, tag)
     WHERE c.run_id=$1 AND c.platform=$2 AND c.key=v.key AND c.status='pending'
     RETURNING c.key`,
    params,
  );
  return rows.map((r) => String(r.key));
}

/** After the POST: each check's task id and the cost task_post reported for it. */
export async function markPosted(runId: string, platform: VisPlatform, posted: { key: string; taskId: string; cost: number }[]): Promise<void> {
  if (!posted.length) return;
  const client = await db();
  const params: unknown[] = [runId, platform];
  const values = posted.map((p) => {
    params.push(p.key, p.taskId, p.cost);
    return `($${params.length - 2}::text, $${params.length - 1}::text, $${params.length}::float8)`;
  });
  await client.query(
    // GREATEST, not +: until a real call settles whether task_get bills too, a task costs the larger
    // of the two charges DataForSEO reported for it — never their sum (the docs disagree).
    `UPDATE aivis_checks c SET status='posted', task_id=v.task_id, cost=GREATEST(c.cost, v.cost), posted_at=now() FROM (VALUES ${values.join(",")}) AS v(key, task_id, cost)
     WHERE c.run_id=$1 AND c.platform=$2 AND c.key=v.key AND c.status IN ('posting','unconfirmed')`,
    params,
  );
}

/** Back to pending (a POST that failed as a whole: nothing was set, nothing charged). */
export async function unmarkPosting(runId: string, platform: VisPlatform, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const client = await db();
  await client.query("UPDATE aivis_checks SET status='pending', tag=NULL WHERE run_id=$1 AND platform=$2 AND key = ANY($3::text[]) AND status IN ('posting','unconfirmed')", [runId, platform, keys]);
}

export async function markFailed(runId: string, platform: VisPlatform, key: string, error: string, costAdd = 0): Promise<void> {
  const client = await db();
  await client.query(
    "UPDATE aivis_checks SET status='failed', state=-1, error=$4, cost=GREATEST(cost, $5), done_at=now() WHERE run_id=$1 AND platform=$2 AND key=$3 AND status NOT IN ('done','failed')",
    [runId, platform, key, error.slice(0, 200), costAdd],
  );
}

/** For JSON.stringify: Postgres refuses JSONB with a NUL or half an emoji, and an answer's own text can have either. */
const storable = (_key: string, value: unknown): unknown =>
  typeof value === "string" ? value.replace(/\u0000/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd") : value;

/**
 * Save a parsed answer. Guarded on status, so a task collected twice (tasks_ready and a direct
 * task_get racing, a resume) is counted once.
 */
export async function saveResult(runId: string, platform: VisPlatform, key: string, facts: CheckFacts, state: CheckState, costAdd = 0): Promise<boolean> {
  const client = await db();
  const res = await client.query(
    "UPDATE aivis_checks SET status='done', state=$4, position=$5, facts=$6::jsonb, cost=GREATEST(cost, $7), done_at=now(), error=NULL WHERE run_id=$1 AND platform=$2 AND key=$3 AND status IN ('pending','posting','posted','unconfirmed')",
    [runId, platform, key, state, facts.p, JSON.stringify(facts, storable), costAdd],
  );
  return res.rowCount > 0;
}

/** Posted (or posting) checks of a run on one platform — and unconfirmed ones, which a late tasks_ready sighting adopts by tag. */
export async function inFlight(runId: string, platform: VisPlatform): Promise<CheckRow[]> {
  const client = await db();
  const { rows } = await client.query("SELECT * FROM aivis_checks WHERE run_id=$1 AND platform=$2 AND status IN ('posting','posted','unconfirmed')", [runId, platform]);
  return rows.map(toCheck);
}

/**
 * Sent with no clear answer, and not listed as finished since. tasks_ready only lists finished tasks, so it
 * may still be running, and may already have been charged.
 */
export async function markUnconfirmed(runId: string, platform: VisPlatform, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const client = await db();
  await client.query(
    "UPDATE aivis_checks SET status='unconfirmed', error='sent with no clear answer: it may already have been charged, and may still be running' WHERE run_id=$1 AND platform=$2 AND key = ANY($3::text[]) AND status='posting' AND task_id IS NULL",
    [runId, platform, keys],
  );
}

/** A cost DataForSEO reported for a check whose result isn't clear yet. */
export async function noteCost(runId: string, platform: VisPlatform, key: string, cost: number): Promise<void> {
  const client = await db();
  await client.query("UPDATE aivis_checks SET cost=GREATEST(cost, $4) WHERE run_id=$1 AND platform=$2 AND key=$3", [runId, platform, key, cost]);
}

/**
 * Continue: unconfirmed checks are sent again, which may charge for them twice. Only after one last look
 * for them, and the user's yes to that and the price (runner.ts continueRun).
 */
export async function resendUnconfirmed(runId: string): Promise<number> {
  const client = await db();
  const res = await client.query("UPDATE aivis_checks SET status='pending', tag=NULL, error=NULL WHERE run_id=$1 AND status='unconfirmed'", [runId]);
  return res.rowCount;
}

/** Per-task "payment required": back to pending, so Continue after a top-up sends them. */
export async function backToPending(runId: string, platform: VisPlatform, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const client = await db();
  await client.query("UPDATE aivis_checks SET status='pending', tag=NULL, task_id=NULL WHERE run_id=$1 AND platform=$2 AND key = ANY($3::text[]) AND status IN ('posting','posted')", [runId, platform, keys]);
}

/** The dearest answer DataForSEO reported on one platform of a run (0 before any). */
export async function maxCheckCost(runId: string, platform: VisPlatform): Promise<number> {
  const client = await db();
  const { rows } = await client.query<{ mx: string | null }>("SELECT max(cost)::text AS mx FROM aivis_checks WHERE run_id=$1 AND platform=$2", [runId, platform]);
  return Number(rows[0]?.mx ?? 0) || 0;
}

/** Keys with at least one finished answer in the run ("checked at these impressions"). */
export async function answeredKeys(runId: string): Promise<string[]> {
  const client = await db();
  const { rows } = await client.query<{ key: string }>("SELECT DISTINCT key FROM aivis_checks WHERE run_id=$1 AND status='done'", [runId]);
  return rows.map((r) => String(r.key));
}

/** The checks not sent yet, by platform (what Continue would send). */
export async function pendingByPlatform(runId: string): Promise<Partial<Record<VisPlatform, number>>> {
  const client = await db();
  const { rows } = await client.query<{ platform: string; n: string }>(
    "SELECT platform, count(*)::text AS n FROM aivis_checks WHERE run_id=$1 AND status IN ('pending','unconfirmed') GROUP BY platform",
    [runId],
  );
  return Object.fromEntries(rows.map((r) => [r.platform, Number(r.n)]));
}

/** Stop: every check not sent yet is cancelled (never charged). Returns how many. */
export async function cancelPending(runId: string): Promise<number> {
  const client = await db();
  const res = await client.query("UPDATE aivis_checks SET status='cancelled', state=-2, error='stopped' WHERE run_id=$1 AND status='pending'", [runId]);
  return res.rowCount;
}

/** Give up on a check: a POST lost before its task id was saved and never seen in tasks_ready. */
export async function markLost(runId: string, platform: VisPlatform, key: string): Promise<void> {
  await markFailed(runId, platform, key, "lost: the task could not be found again after the app restarted");
}

/* ───────────────────────────── report reads ───────────────────────────── */

export interface CompactCheck {
  platform: VisPlatform;
  key: string;
  status: CheckStatus;
  state: CheckState | null;
  position: number | null;
}

/** Status, state and position of every check of a run (no facts): the keyword table's pivot. */
export async function compactChecks(runId: string): Promise<CompactCheck[]> {
  const client = await db();
  const { rows } = await client.query("SELECT platform, key, status, state, position FROM aivis_checks WHERE run_id=$1", [runId]);
  return rows.map((r) => ({
    platform: r.platform as VisPlatform,
    key: String(r.key),
    status: r.status as CheckStatus,
    state: r.state == null ? null : (Number(r.state) as CheckState),
    position: numOrNull(r.position),
  }));
}

/** The facts of every answered check of a run (optionally one platform): aggregation's input. */
export async function factsOfRun(runId: string, platform?: VisPlatform): Promise<{ platform: VisPlatform; key: string; state: CheckState; facts: CheckFacts }[]> {
  const client = await db();
  const { rows } = await client.query(
    `SELECT platform, key, state, facts FROM aivis_checks WHERE run_id=$1 AND status='done' AND facts IS NOT NULL${platform ? " AND platform=$2" : ""}`,
    platform ? [runId, platform] : [runId],
  );
  return rows.map((r) => ({ platform: r.platform as VisPlatform, key: String(r.key), state: Number(r.state) as CheckState, facts: json<CheckFacts>(r.facts, { a: false, c: false, m: false, p: null, y: [], d: [], x: "" }) }));
}

/** One keyword's checks with their facts (the row's detail drawer). */
export async function checksOfKeyword(runId: string, key: string): Promise<{ platform: VisPlatform; status: CheckStatus; state: CheckState | null; error: string | null; cost: number; facts: CheckFacts | null }[]> {
  const client = await db();
  const { rows } = await client.query("SELECT platform, status, state, error, cost, facts FROM aivis_checks WHERE run_id=$1 AND key=$2", [runId, key]);
  return rows.map((r) => ({
    platform: r.platform as VisPlatform,
    status: r.status as CheckStatus,
    state: r.state == null ? null : (Number(r.state) as CheckState),
    error: (r.error as string | null) ?? null,
    cost: Number(r.cost ?? 0),
    facts: r.facts ? json<CheckFacts>(r.facts, null as unknown as CheckFacts) : null,
  }));
}

/** Checks a run skipped or failed, with why (listed on the page). */
export async function skippedAndFailed(runId: string, limit = 500): Promise<{ platform: VisPlatform; key: string; status: CheckStatus; error: string | null }[]> {
  const client = await db();
  const { rows } = await client.query(
    "SELECT platform, key, status, error FROM aivis_checks WHERE run_id=$1 AND status IN ('skipped','failed','cancelled','unconfirmed') ORDER BY status, platform, key LIMIT $2",
    [runId, limit],
  );
  return rows.map((r) => ({ platform: r.platform as VisPlatform, key: String(r.key), status: r.status as CheckStatus, error: (r.error as string | null) ?? null }));
}

/**
 * Keep the trend, drop old check rows of the finished runs past the newest KEEP_RUNS_WITH_CHECKS of a
 * set — but never a keyword × platform's LATEST result: runs check the next batch of keywords
 * so an old run can hold a keyword's only result, and the whole-set report reads it. Only
 * results a newer result for the same keyword × platform replaced go, and rows that are no result
 * (failed, skipped, cancelled, never sent); in-flight rows of a refused run are still collected. The
 * table stays bounded: one latest result per keyword × platform, plus the newest runs whole.
 */
export async function pruneOldChecks(setId: string): Promise<number> {
  const client = await db();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM aivis_runs WHERE set_id=$1 AND status IN ('done','stopped','error') ORDER BY created_at DESC OFFSET $2",
    [setId, KEEP_RUNS_WITH_CHECKS],
  );
  if (!rows.length) return 0;
  const ids = rows.map((r) => r.id);
  const res = await client.query(
    `DELETE FROM aivis_checks c USING aivis_runs r
      WHERE c.run_id = r.id AND c.run_id = ANY($1::text[])
        AND (c.status IN ('failed','skipped','cancelled','pending','unconfirmed')
          OR (c.status IN ('posting','posted') AND r.status IN ('done','stopped'))
          OR (c.status = 'done' AND EXISTS (
            SELECT 1 FROM aivis_checks n JOIN aivis_runs nr ON nr.id = n.run_id
             WHERE nr.set_id = $2 AND n.key = c.key AND n.platform = c.platform AND n.status = 'done'
               AND (n.done_at > c.done_at OR (n.done_at = c.done_at AND nr.created_at > r.created_at)))))`,
    [ids, setId],
  );
  return res.rowCount;
}

/** Delete a set and everything checked for it (a competitor the user no longer follows). */
export async function deleteSet(setId: string): Promise<{ keywords: number; runs: number }> {
  const client = await db();
  const tx = await client.connect();
  try {
    await tx.query("BEGIN");
    const runs = await tx.query<{ id: string }>("SELECT id FROM aivis_runs WHERE set_id=$1", [setId]);
    const ids = runs.rows.map((r) => r.id);
    if (ids.length) await tx.query("DELETE FROM aivis_checks WHERE run_id = ANY($1::text[])", [ids]);
    await tx.query("DELETE FROM aivis_runs WHERE set_id=$1", [setId]);
    const kw = await tx.query("DELETE FROM aivis_keywords WHERE set_id=$1", [setId]);
    await tx.query("DELETE FROM aivis_sets WHERE id=$1", [setId]);
    await tx.query("COMMIT");
    return { keywords: kw.rowCount, runs: ids.length };
  } catch (err) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    tx.release();
  }
}
