/**
 * The whole-set report: what the set looks like now — the LATEST result of every keyword ×
 * platform across every run of the set — instead of one run's results. Runs check the next batch of
 * keywords (./batch), so one run covers only part of the set; the Overview, Results, Competitors,
 * Your pages, the exports and AI chat read this view by default, and a single run stays one pick away.
 * Server-only.
 *
 * The view is a run-shaped object (id "set:<setId>") so the report machinery (./views built, the
 * routes) serves either. Pruning keeps every latest result (store.ts pruneOldChecks), so the view
 * survives old runs losing their rows. The trend plots the set's state after each run: a snapshot
 * saved when the run is read for the last time (./findings), before anything is pruned.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { summarize } from "./report";
import type { CompactCheck, CheckStatus } from "./store";
import type { CheckFacts, CheckState, RunSummary, TrendPoint, VisPlatform, VisRun, VisSet } from "./types";
import { ALL_PLATFORMS, RUN_ACTIVE } from "./types";

export const SET_VIEW_PREFIX = "set:";

export const isSetView = (run: Pick<VisRun, "id">): boolean => run.id.startsWith(SET_VIEW_PREFIX);

/** What the whole-set view covers: "120 keywords checked over 3 runs, latest Oct 29". */
export interface SetCoverage {
  /** Keywords with at least one result. */
  keywords: number;
  /** Runs whose results the view shows (a full re-check replaces older ones). */
  runs: number;
  firstAt: string | null;
  latestAt: string | null;
}

/**
 * The set as a run: platforms of every run, the newest run's market and status (so a run in progress
 * reads as filling in), a version that changes whenever any run moves. Pure: built from the runs list.
 */
export function setViewRun(set: Pick<VisSet, "id" | "scope" | "target" | "brand">, runs: VisRun[]): VisRun {
  const latest = runs[0];
  const used = new Set(runs.flatMap((r) => r.platforms));
  const platforms = ALL_PLATFORMS.filter((p) => used.has(p));
  const active = !!latest && (RUN_ACTIVE.includes(latest.status) || latest.status === "paused");
  return {
    id: `${SET_VIEW_PREFIX}${set.id}`,
    setId: set.id,
    scope: set.scope,
    target: set.target,
    brand: set.brand,
    status: active ? latest.status : "done",
    queue: latest?.queue ?? "standard",
    platforms,
    locationName: latest?.locationName ?? "",
    languageCode: latest?.languageCode ?? "",
    kind: "all",
    keywordCount: 0,
    total: runs.reduce((s, r) => s + r.total, 0),
    done: runs.reduce((s, r) => s + r.done, 0),
    failed: runs.reduce((s, r) => s + r.failed, 0),
    skipped: runs.reduce((s, r) => s + r.skipped, 0),
    unconfirmed: runs.reduce((s, r) => s + r.unconfirmed, 0),
    estimate: runs.reduce((s, r) => s + r.estimate, 0),
    cost: Math.round(runs.reduce((s, r) => s + r.cost, 0) * 1e6) / 1e6,
    error: null,
    createdAt: runs[runs.length - 1]?.createdAt ?? "",
    // The cache version (./views built): any run that moves changes it.
    updatedAt: runs.map((r) => `${r.id}:${r.done}:${r.status}:${r.updatedAt}`).join("|"),
    finishedAt: active ? null : (latest?.finishedAt ?? null),
  };
}

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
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
const EMPTY_FACTS: CheckFacts = { a: false, c: false, m: false, p: null, y: [], d: [], x: "" };

/**
 * The latest row per keyword × platform: a result (newest first) beats a check still waiting in an
 * open run, which beats a failure, which beats a language skip. Stopped-before-sending rows and the
 * never-sent rows of finished runs are not part of the set's state. `upTo` (a run's creation time)
 * reads the set as it was after that run (the trend's snapshots: results only).
 */
const LATEST_SQL = (upTo: boolean, resultsOnly: boolean) => `
  SELECT DISTINCT ON (c.key, c.platform) c.platform, c.key, c.status, c.state, c.position, c.run_id, c.done_at,
         CASE WHEN c.status = 'done' THEN c.facts END AS facts
    FROM aivis_checks c JOIN aivis_runs r ON r.id = c.run_id
   WHERE r.set_id = $1 AND c.status <> 'cancelled'
     AND NOT (c.status IN ('pending','unconfirmed') AND r.status IN ('done','stopped','error'))
     ${resultsOnly ? "AND c.status = 'done'" : ""}
     ${upTo ? "AND r.created_at <= $2::timestamptz" : ""}
   ORDER BY c.key, c.platform,
     CASE c.status WHEN 'done' THEN 0 WHEN 'failed' THEN 2 WHEN 'skipped' THEN 3 ELSE 1 END,
     c.done_at DESC NULLS LAST, r.created_at DESC`;

export interface SetChecks {
  checks: CompactCheck[];
  facts: { platform: VisPlatform; key: string; state: CheckState; facts: CheckFacts }[];
  coverage: SetCoverage;
}

function readRows(rows: Record<string, unknown>[]): SetChecks {
  const checks: CompactCheck[] = [];
  const facts: SetChecks["facts"] = [];
  const keys = new Set<string>();
  const runs = new Set<string>();
  let first: string | null = null;
  let latest: string | null = null;
  for (const r of rows) {
    const platform = r.platform as VisPlatform;
    const key = String(r.key);
    const status = r.status as CheckStatus;
    const state = r.state == null ? null : (Number(r.state) as CheckState);
    checks.push({ platform, key, status, state, position: r.position == null ? null : Number(r.position) });
    if (status !== "done") continue;
    facts.push({ platform, key, state: (state ?? 0) as CheckState, facts: json<CheckFacts>(r.facts, EMPTY_FACTS) });
    keys.add(key);
    runs.add(String(r.run_id));
    const at = iso(r.done_at);
    if (at && (!first || at < first)) first = at;
    if (at && (!latest || at > latest)) latest = at;
  }
  return { checks, facts, coverage: { keywords: keys.size, runs: runs.size, firstAt: first, latestAt: latest } };
}

/** The set's current state: the latest row of every keyword × platform, with the facts of each result. */
export async function loadSetChecks(setId: string): Promise<SetChecks> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(LATEST_SQL(false, false), [setId]);
  return readRows(rows);
}

/** How many answers each run still holds (the run picker greys out a run whose results all were replaced). */
export async function resultsPerRun(runIds: string[]): Promise<Map<string, number>> {
  if (!runIds.length) return new Map();
  const client = await db();
  const { rows } = await client.query<{ run_id: string; n: string }>(
    "SELECT run_id, count(*)::text AS n FROM aivis_checks WHERE run_id = ANY($1::text[]) AND status='done' GROUP BY run_id",
    [runIds],
  );
  return new Map(rows.map((r) => [r.run_id, Number(r.n)] as const));
}

/**
 * Keywords counted as checked with no result left to show: what an older version pruned
 * before this one kept every latest result. The report says so instead of reading as fewer checks.
 */
export async function checkedWithoutResult(setId: string): Promise<number> {
  const client = await db();
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM aivis_keywords k
      WHERE k.set_id=$1 AND k.checked_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM aivis_checks c JOIN aivis_runs r ON r.id = c.run_id WHERE r.set_id=$1 AND c.key = k.key AND c.status = 'done')`,
    [setId],
  );
  return Number(rows[0]?.n ?? 0);
}

/** One keyword's latest check per platform across the set's runs (the Results row's detail). */
export async function latestChecksOfKeyword(
  setId: string,
  key: string,
): Promise<{ platform: VisPlatform; status: CheckStatus; state: CheckState | null; error: string | null; cost: number; facts: CheckFacts | null; at: string | null }[]> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT ON (c.platform) c.platform, c.status, c.state, c.error, c.cost, c.facts, c.done_at
       FROM aivis_checks c JOIN aivis_runs r ON r.id = c.run_id
      WHERE r.set_id = $1 AND c.key = $2 AND c.status <> 'cancelled'
      ORDER BY c.platform, CASE c.status WHEN 'done' THEN 0 WHEN 'failed' THEN 2 WHEN 'skipped' THEN 3 ELSE 1 END, c.done_at DESC NULLS LAST, r.created_at DESC`,
    [setId, key],
  );
  return rows.map((r) => ({
    platform: r.platform as VisPlatform,
    status: r.status as CheckStatus,
    state: r.state == null ? null : (Number(r.state) as CheckState),
    error: (r.error as string | null) ?? null,
    cost: Number(r.cost ?? 0),
    facts: r.facts ? json<CheckFacts>(r.facts, EMPTY_FACTS) : null,
    at: iso(r.done_at),
  }));
}

/** The set after one run, kept in that run's summary (`summary.set`) for the trend. */
export interface SetSnapshot {
  keywords: number;
  overallShare: number;
  cited: number;
  byPlatform: Partial<Record<VisPlatform, { cited: number; checked: number; share: number }>>;
}

/**
 * Snapshot the set's state after `run` (its results and every earlier run's latest ones) into the
 * run's saved summary. Done once, when the run is read for the last time — before its rows can be
 * pruned. A run without a saved summary (refused) has no trend point to carry it.
 */
export async function snapshotAfterRun(run: { id: string; setId: string; target: string; createdAt: string }): Promise<SetSnapshot | null> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(LATEST_SQL(true, true), [run.setId, run.createdAt]);
  const view = readRows(rows);
  const s = summarize({ runId: run.id, at: run.createdAt, target: run.target, platforms: [...ALL_PLATFORMS], keywordCount: view.coverage.keywords, facts: view.facts, statuses: [], topN: 1 });
  const byPlatform: SetSnapshot["byPlatform"] = {};
  for (const p of s.platforms) if (p.checked) byPlatform[p.platform] = { cited: p.cited, checked: p.checked, share: p.share };
  const snap: SetSnapshot = { keywords: view.coverage.keywords, overallShare: s.overall.share, cited: s.overall.cited, byPlatform };
  await client.query("UPDATE aivis_runs SET summary = jsonb_set(summary, '{set}', $2::jsonb) WHERE id=$1 AND summary IS NOT NULL", [run.id, JSON.stringify(snap)]);
  return snap;
}

/**
 * The trend as whole-set points: each finished run's point carries the set's state after it (its
 * snapshot), so a batch of new keywords never reads as a drop. A run from before snapshots keeps its
 * own numbers.
 */
export function setTrend(points: TrendPoint[], runs: { id: string; summary: RunSummary | null }[]): TrendPoint[] {
  const snaps = new Map(runs.map((r) => [r.id, (r.summary as (RunSummary & { set?: SetSnapshot }) | null)?.set] as const));
  return points.map((t) => {
    const s = snaps.get(t.runId);
    // An empty snapshot is never the set's state after a run that had results (older versions saved
    // some for runs already pruned): the run's own numbers stand instead.
    return s && s.keywords > 0 ? { ...t, keywords: s.keywords, byPlatform: s.byPlatform, overallShare: s.overallShare, cited: s.cited } : t;
  });
}
