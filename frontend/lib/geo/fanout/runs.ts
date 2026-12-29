/**
 * The database half of a keyword's saved lookups and the History tab (./history.ts is the pure half).
 * Server-only. Everything here reads what is already saved: no call here spends anything.
 *
 *  - fanout_runs: what a lookup remembers beyond its answers (market, the engines that failed).
 *  - fanout_answers.run_id: which answers one lookup made. Older answers have none (see ./history.ts).
 *  - fanout_queries by keyword: the searches AI Visibility checks and "Get every mention" recorded for
 *    it, which have no answer text. A row's `srcs` says where it came from.
 *
 * Lists read an answer's fields and never its text (a keyword can hold 1,000 answers of ~10 KB each);
 * only the run on screen loads whole.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { oneLine } from "@/lib/llm-prompt/md";
import { ENGINES, isBrandState, isEngine, type BrandState } from "./model";
import { ANSWERS_KEPT, PREDICTED_KEPT, hitsVersion } from "./store";
import { changesSince, groupRuns, type AnswerSummary, type CheckKeywordRow, type EngineChange, type LookupRun, type Market, type RunRecord } from "./history";
import type { FanoutAnswer, FanoutEngine } from "./types";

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

const marketOf = (v: unknown): Market | null => {
  const m = json<Partial<Market> | null>(v, null);
  return m && typeof m.locationName === "string" && typeof m.languageCode === "string" ? { locationName: m.locationName, languageCode: m.languageCode } : null;
};

/** The longest keyword kept, as Get fan-out sends it. */
export const KEYWORD_MAX = 200;

/** A typed keyword (or `?q=`) as one clean line: no invisible characters or NUL, bounded. It stays text everywhere. */
export const cleanKeywordText = (raw: unknown): string => oneLine(String(raw ?? "").replace(/\u0000/g, " ")).slice(0, KEYWORD_MAX).trim();

/* ───────────────────────────── saving a run ───────────────────────────── */

export async function saveFanoutRun(input: { id: string; scope: string; keyword: string; market: Market; engines: FanoutEngine[]; failed: { engine: FanoutEngine; message: string }[]; answered: number; cost: number; createdAt: string }): Promise<void> {
  const client = await db();
  await client.query("INSERT INTO fanout_runs (id, scope, kw_key, keyword, data, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::timestamptz) ON CONFLICT (id) DO NOTHING", [
    input.id,
    input.scope,
    keywordKey(input.keyword),
    input.keyword,
    JSON.stringify({ market: input.market, engines: input.engines, failed: input.failed, answered: input.answered, cost: input.cost }),
    input.createdAt,
  ]);
  // As many as the answers they describe could need.
  await client.query("DELETE FROM fanout_runs WHERE scope=$1 AND id IN (SELECT id FROM fanout_runs WHERE scope=$1 ORDER BY created_at DESC OFFSET $2)", [input.scope, ANSWERS_KEPT + PREDICTED_KEPT]);
}

/* ───────────────────────────── reading runs ───────────────────────────── */

type SummaryRow = Record<string, unknown>;

const toSummary = (r: SummaryRow): AnswerSummary | null => {
  if (!isEngine(r.engine)) return null;
  const fanOut = json<unknown[]>(r.fan_out, []).filter((q): q is string => typeof q === "string");
  const brand = json<{ cited?: boolean; mentioned?: boolean; position?: number | null }>(r.brand, {});
  return {
    id: String(r.id),
    runId: r.run_id ? String(r.run_id) : null,
    engine: r.engine,
    keyword: String(r.keyword),
    kwKey: String(r.kw_key),
    createdAt: iso(r.created_at),
    fanOut,
    searches: r.searches == null ? fanOut.length : Number(r.searches),
    brand: { cited: !!brand.cited, mentioned: !!brand.mentioned, position: brand.position ?? null },
    answered: !!r.answered,
    cost: Number(json<unknown>(r.cost, 0)) || 0,
    predicted: json<unknown>(r.predicted, false) === true,
    market: marketOf(r.market),
    model: r.model ? String(r.model) : null,
  };
};

/**
 * A Brain's answers without their text, newest first (one keyword's, when given). The searches come along
 * for one keyword, where they are compared; across the Brain only their count, which is all a row shows.
 */
export async function answerSummaries(scope: string, kwKey?: string): Promise<AnswerSummary[]> {
  const client = await db();
  const fields = `id, run_id, engine, keyword, kw_key, created_at, data->'brand' AS brand, data->'cost' AS cost, data->'predicted' AS predicted, data->'market' AS market, data->>'model' AS model,
    (COALESCE(data->>'text', '') <> '' OR jsonb_array_length(COALESCE(data->'citations', '[]'::jsonb)) > 0) AS answered`;
  const { rows } = kwKey
    ? await client.query(`SELECT ${fields}, data->'fanOut' AS fan_out FROM fanout_answers WHERE scope=$1 AND kw_key=$2 ORDER BY created_at DESC`, [scope, kwKey])
    : await client.query(`SELECT ${fields}, jsonb_array_length(COALESCE(data->'fanOut', '[]'::jsonb)) AS searches FROM fanout_answers WHERE scope=$1 ORDER BY created_at DESC`, [scope]);
  return rows.map(toSummary).filter((a): a is AnswerSummary => !!a);
}

export async function runRecords(scope: string, kwKey?: string): Promise<RunRecord[]> {
  const client = await db();
  const { rows } = kwKey
    ? await client.query("SELECT id, kw_key, keyword, data, created_at FROM fanout_runs WHERE scope=$1 AND kw_key=$2 ORDER BY created_at DESC", [scope, kwKey])
    : await client.query("SELECT id, kw_key, keyword, data, created_at FROM fanout_runs WHERE scope=$1 ORDER BY created_at DESC", [scope]);
  return rows.map((r) => {
    const d = json<{ market?: unknown; engines?: unknown[]; failed?: { engine?: unknown; message?: unknown }[]; answered?: unknown; cost?: unknown }>(r.data, {});
    return {
      id: String(r.id),
      kwKey: String(r.kw_key),
      keyword: String(r.keyword),
      market: marketOf(d.market),
      engines: (d.engines ?? []).filter(isEngine),
      failed: (d.failed ?? []).flatMap((f) => (isEngine(f?.engine) ? [{ engine: f.engine, message: String(f.message ?? "") }] : [])),
      answered: Number(d.answered) || 0,
      cost: Number(d.cost) || 0,
      createdAt: iso(r.created_at),
    };
  });
}

/** Whole answers by id, for the one run on screen. */
export async function answersByIds(scope: string, ids: string[]): Promise<FanoutAnswer[]> {
  if (!ids.length) return [];
  const client = await db();
  const { rows } = await client.query("SELECT data FROM fanout_answers WHERE scope=$1 AND id = ANY($2::text[])", [scope, ids]);
  return rows.map((r) => json<FanoutAnswer | null>(r.data, null)).filter((a): a is FanoutAnswer => !!a && typeof a.id === "string");
}

/* ───────────────────────────── searches seen without a lookup ───────────────────────────── */

export type SeenOrigin = "check" | "mentions";

export interface SeenSearch {
  key: string;
  query: string;
  engine: FanoutEngine;
  brand: BrandState;
  times: number;
  firstSeen: string;
  lastSeen: string;
  origins: SeenOrigin[];
}

async function checkRunIds(client: Pg, scope: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>("SELECT id FROM aivis_runs WHERE scope=$1", [scope]);
  return rows.map((r) => String(r.id));
}

/**
 * The searches recorded for a keyword by AI Visibility checks and "Get every mention": the ones with no
 * saved answer behind them. A row only a lookup produced is left out, as that lookup is listed itself.
 */
export async function seenSearches(scope: string, kwKey: string): Promise<SeenSearch[]> {
  const client = await db();
  const [ids, { rows }] = await Promise.all([
    checkRunIds(client, scope),
    client.query("SELECT qkey, query, engine, brand, times, first_seen, last_seen, srcs FROM fanout_queries WHERE scope=$1 AND kw_key=$2 ORDER BY last_seen DESC LIMIT 500", [scope, kwKey]),
  ]);
  const isCheck = new Set(ids);
  const out: SeenSearch[] = [];
  for (const r of rows) {
    if (!isEngine(r.engine)) continue;
    const srcs = Array.isArray(r.srcs) ? (r.srcs as unknown[]).map(String) : [];
    const origins: SeenOrigin[] = [];
    if (srcs.some((s) => isCheck.has(s))) origins.push("check");
    if (srcs.some((s) => s.startsWith("mentions:"))) origins.push("mentions");
    if (!origins.length) continue;
    out.push({ key: String(r.qkey), query: String(r.query), engine: r.engine, brand: isBrandState(r.brand) ? r.brand : "none", times: Number(r.times) || 1, firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen), origins });
  }
  return out;
}

type G = typeof globalThis & { __rnFanoutCheckRows?: Map<string, { version: string; rows: CheckKeywordRow[] }> };
const checkCache = (): Map<string, { version: string; rows: CheckKeywordRow[] }> => ((globalThis as G).__rnFanoutCheckRows ??= new Map());

/**
 * The keywords AI Visibility checks recorded searches for, one row each with its last-seen date. One pass
 * over the Brain's rows, kept until they change: History asks on every page and sort.
 */
export async function checkKeywordRows(scope: string): Promise<CheckKeywordRow[]> {
  const version = await hitsVersion(scope);
  const hit = checkCache().get(scope);
  if (hit && hit.version === version) return hit.rows;
  const client = await db();
  const ids = await checkRunIds(client, scope);
  let out: CheckKeywordRow[] = [];
  if (ids.length) {
    const { rows } = await client.query(
      `SELECT kw_key, max(keyword) AS keyword, count(*)::int AS searches, array_agg(DISTINCT engine) AS engines, max(last_seen) AS last_seen,
              bool_or(brand='cited') AS cited, bool_or(brand='named') AS named, bool_or(brand='absent') AS absent
         FROM fanout_queries WHERE scope=$1 AND srcs && $2::text[] GROUP BY kw_key`,
      [scope, ids],
    );
    out = rows.map((r) => ({
      kwKey: String(r.kw_key),
      keyword: String(r.keyword),
      searches: Number(r.searches) || 0,
      engines: (Array.isArray(r.engines) ? r.engines : []).filter(isEngine),
      lastSeen: iso(r.last_seen),
      brand: r.cited ? "cited" : r.named ? "named" : r.absent ? "absent" : "none",
    }));
  }
  checkCache().set(scope, { version, rows: out });
  if (checkCache().size > 4) checkCache().delete(checkCache().keys().next().value as string);
  return out;
}

/* ───────────────────────────── suggestions while typing ───────────────────────────── */

export interface KeywordSuggestion {
  keyword: string;
  /** Saved lookups (answers) for it. */
  answers: number;
  /** Searches recorded for it from any source. */
  searches: number;
  lastAt: string;
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, "\\$&");

/**
 * Saved keywords that contain what was typed, the ones starting with it first, then the newest. Empty
 * input: the newest saved keywords. The text is a plain string: its wildcards are escaped.
 */
export async function suggestKeywords(scope: string, typed: string, limit = 8): Promise<KeywordSuggestion[]> {
  const client = await db();
  const key = keywordKey(cleanKeywordText(typed));
  const like = `%${likeEscape(key)}%`;
  const [answers, hits] = await Promise.all([
    client.query("SELECT kw_key, max(keyword) AS keyword, count(*)::int AS n, max(created_at) AS at FROM fanout_answers WHERE scope=$1 AND kw_key LIKE $2 ESCAPE '\\' GROUP BY kw_key ORDER BY at DESC LIMIT 50", [scope, like]),
    client.query("SELECT kw_key, max(keyword) AS keyword, count(*)::int AS n, max(last_seen) AS at FROM fanout_queries WHERE scope=$1 AND kw_key LIKE $2 ESCAPE '\\' GROUP BY kw_key ORDER BY at DESC LIMIT 50", [scope, like]),
  ]);
  const by = new Map<string, KeywordSuggestion>();
  for (const r of answers.rows) by.set(String(r.kw_key), { keyword: String(r.keyword), answers: Number(r.n) || 0, searches: 0, lastAt: iso(r.at) });
  for (const r of hits.rows) {
    const k = String(r.kw_key);
    const at = iso(r.at);
    const was = by.get(k);
    if (was) {
      was.searches = Number(r.n) || 0;
      if (at > was.lastAt) was.lastAt = at;
    } else by.set(k, { keyword: String(r.keyword), answers: 0, searches: Number(r.n) || 0, lastAt: at });
  }
  return [...by.entries()]
    .sort(([a, x], [b, y]) => Number(b.startsWith(key)) - Number(a.startsWith(key)) || y.lastAt.localeCompare(x.lastAt) || a.localeCompare(b))
    .slice(0, Math.min(20, Math.max(1, limit)))
    .map(([, v]) => v);
}

/* ───────────────────────────── the limits ───────────────────────────── */

export interface AnswerLimits {
  paidMax: number;
  predictedMax: number;
  paid: number;
  predicted: number;
  paidDropped: number;
  predictedDropped: number;
}

/** How many answers are kept, the limit on each class, and how many the limits have dropped. */
export async function answerLimits(scope: string): Promise<AnswerLimits> {
  const client = await db();
  const [counts, state] = await Promise.all([
    client.query<{ predicted: boolean; n: number }>("SELECT (engine = 'google_predicted') AS predicted, count(*)::int AS n FROM fanout_answers WHERE scope=$1 GROUP BY 1", [scope]),
    client.query<{ answers_dropped: number; predicted_dropped: number }>("SELECT answers_dropped, predicted_dropped FROM fanout_state WHERE scope=$1", [scope]),
  ]);
  return {
    paidMax: ANSWERS_KEPT,
    predictedMax: PREDICTED_KEPT,
    paid: Number(counts.rows.find((r) => !r.predicted)?.n ?? 0),
    predicted: Number(counts.rows.find((r) => r.predicted)?.n ?? 0),
    paidDropped: Number(state.rows[0]?.answers_dropped ?? 0),
    predictedDropped: Number(state.rows[0]?.predicted_dropped ?? 0),
  };
}

/* ───────────────────────────── a keyword's page ───────────────────────────── */

/** Which of these folded queries are already keywords of the property's AI Visibility set. */
export async function trackedAmong(setId: string | null | undefined, keys: string[]): Promise<string[]> {
  if (!setId || !keys.length) return [];
  const client = await db();
  const { rows } = await client.query<{ key: string }>("SELECT key FROM aivis_keywords WHERE set_id=$1 AND key = ANY($2::text[])", [setId, keys]);
  return rows.map((r) => String(r.key));
}

export interface KeywordView {
  keyword: string;
  key: string;
  runs: LookupRun[];
  /** The run on screen, as saved: its answers whole, in the engines' order, and who failed. */
  run: { id: string; at: string; market: Market | null; cost: number; old: boolean; trimmed: boolean; answers: FanoutAnswer[]; failed: { engine: FanoutEngine; message: string }[] } | null;
  /** A `run` was asked for that is not (or no longer) saved. */
  runMissing: boolean;
  changes: EngineChange[];
  seen: SeenSearch[];
}

/** Everything saved for a keyword, free: its runs, the one asked for (else the newest), what changed, and the searches seen elsewhere. */
export async function keywordView(scope: string, q: unknown, runParam?: unknown): Promise<KeywordView> {
  const keyword = cleanKeywordText(q);
  const key = keywordKey(keyword);
  if (!key) return { keyword: "", key: "", runs: [], run: null, runMissing: false, changes: [], seen: [] };
  const [summaries, records, seen] = await Promise.all([answerSummaries(scope, key), runRecords(scope, key), seenSearches(scope, key)]);
  const runs = groupRuns(summaries, records);
  const wanted = typeof runParam === "string" ? runParam.slice(0, 600) : "";
  const chosen = (wanted && runs.find((r) => r.id === wanted)) || runs[0] || null;
  let run: KeywordView["run"] = null;
  if (chosen) {
    const answers = await answersByIds(scope, chosen.engines.flatMap((e) => (e.answerId ? [e.answerId] : [])));
    answers.sort((a, b) => ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine));
    run = {
      id: chosen.id,
      at: chosen.at,
      market: chosen.market,
      cost: chosen.cost,
      old: chosen.old,
      trimmed: chosen.trimmed,
      answers,
      failed: chosen.engines.flatMap((e) => (e.failed ? [{ engine: e.engine, message: e.failed }] : [])),
    };
  }
  // The spelling of its newest lookup, when there is one: a user's "BEST CRM" opens "best crm".
  return { keyword: runs[0]?.keyword ?? keyword, key, runs, run, runMissing: !!wanted && chosen?.id !== wanted, changes: chosen ? changesSince(runs, chosen.id) : [], seen };
}

/** A run as a row of a list, without its searches: the picker holds up to 1,000 of these. */
export const slimRun = (r: LookupRun) => ({
  id: r.id,
  at: r.at,
  market: r.market,
  searches: r.searches,
  brand: r.brand,
  cost: r.cost,
  old: r.old,
  trimmed: r.trimmed,
  engines: r.engines.map((e) => ({ engine: e.engine, searches: e.searches, failed: !!e.failed, predicted: e.predicted })),
});
