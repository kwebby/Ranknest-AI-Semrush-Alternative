/**
 * What the keyword checks FOUND, copied out of the check rows before they are pruned. Server-only.
 *
 *  - aivis_keywords.checked_on / checked_at: per keyword, when a result was last saved on each
 *    platform. Set from saved RESULTS only (status done — a sent, failed or skipped check never
 *    counts), so "Next 50 unchecked" (./batch) skips exactly what came back.
 *  - aivis_mentions: every keyword × platform whose answer cited or named the target (CheckFacts c /
 *    m), with its position, cited URL and excerpt, first found / last seen — and gone_at when a later
 *    check of it no longer found the target. The Mentions tab shows them next to the AI mentions database.
 *
 * recordFindings reads each run's check rows from where it stopped last time (aivis_runs.findings_upto,
 * a couple of seconds back so a result saved in the same instant is never missed; every write here is
 * idempotent) and marks a finished run done. It runs where a run finishes (runner.ts finish, before
 * pruneOldChecks) and before every read of the keywords or the mentions, so the highlights fill in as
 * answers arrive and existing checks are back-filled the first time a set is opened after the update.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { writeFinds } from "@/lib/geo/mentions/local";
import { defaultReport, listReports, reportBundle } from "@/lib/geo/mentions/reports";
import { droppedCount, hasStored } from "@/lib/geo/mentions/store";
import { ORIGIN_BIT, originsOf } from "@/lib/geo/mentions/types";
import type { AiVisPrompt } from "@/lib/geo/types";
import { keywordKey } from "./keywords";
import { FAMILY_LABEL, familyOfLabel, type CheckMention, type MentionFamily, type MergedPrompt } from "./mentions";
import { snapshotAfterRun } from "./setview";
import { lookUp } from "./store";
import type { VisPlatform } from "./types";
import { PLATFORM_LABEL } from "./types";

async function db(): Promise<Pg> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  return client;
}

/** Rows read per statement: small, so a long first back-fill never holds the one database connection long. */
const PAGE = 2000;
const BATCH = 400;
/** Results saved within this much of the last one read are read again (same-instant timestamps). */
const LOOKBACK = "2 seconds";
/** How long a page read waits for a pass before answering "bringing your earlier checks in". */
export const SYNC_WAIT_MS = 700;
let syncWait = SYNC_WAIT_MS;

/** Tests: make every page read wait less (or more) for a pass. Inert in production. */
export function setSyncWaitForTest(ms: number | null): void {
  if (process.env.NODE_ENV === "production") return;
  syncWait = ms ?? SYNC_WAIT_MS;
}

type Pass = Promise<{ runs: number; results: number; mentions: number }>;

/**
 * Let the event loop run between statements. The embedded database answers without ever yielding to
 * timers or other requests, so a long pass would otherwise hold the server for its whole length
 * (4.7 s for 40,000 results measured) — and the page read's time cap could never fire.
 */
const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
type G = typeof globalThis & { __rnAivisFindings?: Map<string, Pass> };
const locks = ((globalThis as G).__rnAivisFindings ??= new Map());

/**
 * One pass per set at a time, each after the one before it (the runner's finish needs a pass that
 * starts after its own results were saved).
 */
export function recordFindings(setId: string): Pass {
  const before = locks.get(setId) ?? Promise.resolve();
  const mine: Pass = before.catch(() => undefined).then(() => recordLocked(setId));
  locks.set(setId, mine);
  void mine
    .finally(() => {
      if (locks.get(setId) === mine) locks.delete(setId);
    })
    .catch(() => undefined);
  return mine;
}

/**
 * For page reads: join the pass already going (or start one) and wait at most `waitMs`. The first
 * read after an update can have tens of thousands of earlier check rows to bring in; it carries on in
 * the background, the page says "Bringing your earlier checks in…" and asks again — a request never
 * blocks for the whole back-fill, and two passes never race (recordFindings chains them).
 *
 * A pass that fails while it's waited for is thrown, and never counts as caught up: a price or run made
 * then could pay again for answers that are already back.
 */
export async function syncFindings(setId: string, waitMs = syncWait): Promise<{ catchingUp: boolean }> {
  const pass = locks.get(setId) ?? recordFindings(setId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    pass.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    }),
  ]).finally(() => clearTimeout(timer));
  return { catchingUp: !done };
}

interface Row {
  platform: VisPlatform;
  key: string;
  keyword: string | null;
  at: string;
  c: boolean;
  m: boolean;
  p: number | null;
  u: string | null;
  x: string;
}

async function recordLocked(setId: string): Promise<{ runs: number; results: number; mentions: number }> {
  const client = await db();
  // Self-healing: older versions saved an empty snapshot for runs whose rows were pruned;
  // a run that had results can never leave the set empty, so such a snapshot is dropped (the trend then
  // uses the run's own summary).
  await client.query(
    `UPDATE aivis_runs SET summary = summary - 'set'
      WHERE set_id=$1 AND summary ? 'set' AND COALESCE((summary->'set'->>'keywords')::int, 0) = 0
        AND COALESCE((summary->'overall'->>'checked')::int, 0) > 0`,
    [setId],
  );
  const { rows: runs } = await client.query<{ id: string; scope: string; target: string; status: string; upto: string | null; created: string }>(
    "SELECT id, scope, target, status, findings_upto::text AS upto, created_at::text AS created FROM aivis_runs WHERE set_id=$1 AND NOT findings_done ORDER BY created_at",
    [setId],
  );
  let results = 0;
  let mentions = 0;
  for (const run of runs) {
    // The status first: a run that is done or stopped has every result saved already, so this pass is its
    // last. A refused run (error) may still be collecting what it sent.
    let final = run.status === "done" || run.status === "stopped";
    if (run.status === "error") {
      const flying = await client.query("SELECT 1 FROM aivis_checks WHERE run_id=$1 AND status IN ('posting','posted') LIMIT 1", [run.id]);
      final = !flying.rows.length;
    }
    let cursor: [string, string, string] | null = null;
    let upto = run.upto;
    for (;;) {
      const params: unknown[] = [run.id, setId];
      let where = "";
      if (cursor) {
        params.push(...cursor);
        where = "AND (c.done_at, c.platform, c.key) > ($3::timestamptz, $4::text, $5::text)";
      } else if (run.upto) {
        params.push(run.upto);
        where = `AND c.done_at >= $3::timestamptz - interval '${LOOKBACK}'`;
      }
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT c.platform, c.key, k.keyword, c.done_at::text AS at,
                COALESCE((c.facts->>'c')::boolean, false) AS c, COALESCE((c.facts->>'m')::boolean, false) AS m,
                CASE WHEN jsonb_typeof(c.facts->'p') = 'number' THEN (c.facts->>'p')::int END AS p,
                c.facts->'y'->>0 AS u, left(COALESCE(c.facts->>'x', ''), 300) AS x
           FROM aivis_checks c LEFT JOIN aivis_keywords k ON k.set_id=$2 AND k.key=c.key
          WHERE c.run_id=$1 AND c.status='done' AND c.done_at IS NOT NULL AND c.facts IS NOT NULL ${where}
          ORDER BY c.done_at, c.platform, c.key LIMIT ${PAGE}`,
        params,
      );
      if (!rows.length) break;
      const page: Row[] = rows.map((r) => ({
        platform: r.platform as VisPlatform,
        key: String(r.key),
        keyword: r.keyword == null ? null : String(r.keyword),
        at: String(r.at),
        c: !!r.c,
        m: !!r.m,
        p: r.p == null ? null : Number(r.p),
        u: r.u == null ? null : String(r.u).slice(0, 2000),
        x: String(r.x ?? ""),
      }));
      await markCheckedOn(client, setId, page);
      await yieldNow();
      mentions += await upsertMentions(client, run, page);
      await yieldNow();
      results += page.length;
      const last = page[page.length - 1];
      cursor = [last.at, last.platform, last.key];
      upto = last.at;
      // Saved page by page: a pass cut off (a restart) picks up from here.
      await client.query("UPDATE aivis_runs SET findings_upto = $2::timestamptz WHERE id=$1", [run.id, upto]);
      if (rows.length < PAGE) break;
    }
    // The set's state after this run, for the trend — taken now, before pruneOldChecks can drop rows. A
    // run whose results are already gone (an older version pruned every row of older runs) gets none: the snapshot
    // would read an empty set, so its trend point keeps the run's own saved summary.
    if (final) {
      const kept = await client.query("SELECT 1 FROM aivis_checks WHERE run_id=$1 AND status='done' LIMIT 1", [run.id]);
      if (kept.rows.length) await snapshotAfterRun({ id: run.id, setId, target: run.target, createdAt: run.created }).catch(() => null);
    }
    await client.query("UPDATE aivis_runs SET findings_upto = COALESCE($2::timestamptz, findings_upto), findings_done = $3 WHERE id=$1", [run.id, upto, final]);
  }
  await recoverLegacyChecked(client, setId);
  return { runs: runs.length, results, mentions };
}

/**
 * Upgrading from an older version, whose pruneOldChecks deleted EVERY row of the runs older than the newest
 * three: what those runs found is gone, but two facts survive per run and per keyword —
 *  - the run itself (aivis_runs): its platforms, how many keywords it checked (keyword_count), its kind
 *    (that version checked "the top N by impressions" or all of them — "all"; or only keywords whose
 *    impressions changed — "changed", a re-check of keywords checked before), and its saved summary;
 *  - per keyword, checked_impressions: set when a run's answer for it came back (markChecked), so a
 *    keyword with it was answered by SOME finished run.
 * Rule, once per such run (newest first, so a keyword carries the latest date): its keyword_count top keywords, in the "Top" order, among the
 * keywords some run answered, are taken as checked on that run's platforms, dated when it ran — unless
 * a surviving row already says when (a real result always wins). "Changed" runs add nothing (their
 * keywords were checked by an earlier run). Then any keyword some run answered that still has no
 * platform at all can only have been answered by one of those pruned runs: it is taken as checked on
 * the platforms EVERY one of them asked, dated by the newest. It cannot know a filter the user used
 * then, so it can miss or over-include a few; it never invents a result to show, only stops the next
 * batch from paying again for what was already checked. Marked `summary.legacy` so it runs once per run.
 */
async function recoverLegacyChecked(client: Pg, setId: string): Promise<number> {
  const { rows } = await client.query<{ id: string; platforms: unknown; n: number; at: string; kind: string }>(
    `SELECT r.id, r.platforms, r.keyword_count AS n, r.created_at::text AS at, r.kind FROM aivis_runs r
      WHERE r.set_id=$1 AND r.status IN ('done','stopped') AND r.summary IS NOT NULL
        AND NOT (r.summary ? 'set') AND NOT (r.summary ? 'legacy')
        AND COALESCE((r.summary->'overall'->>'checked')::int, 0) > 0
        AND NOT EXISTS (SELECT 1 FROM aivis_checks c WHERE c.run_id = r.id)
      ORDER BY r.created_at DESC`,
    [setId],
  );
  let touched = 0;
  let common: string[] | null = null;
  for (const r of rows) {
    const platforms: string[] = (Array.isArray(r.platforms) ? r.platforms : JSON.parse(String(r.platforms ?? "[]"))).map(String);
    common = common ? common.filter((p) => platforms.includes(p)) : platforms;
    if (r.kind !== "changed" && platforms.length && Number(r.n) > 0) {
      const res = await client.query(
        `WITH ranked AS (
           SELECT key, row_number() OVER (ORDER BY gsc_stale, impressions DESC NULLS LAST, volume DESC NULLS LAST, clicks DESC NULLS LAST, seq) AS rn
             FROM aivis_keywords WHERE set_id=$1 AND checked_impressions IS NOT NULL
         )
         UPDATE aivis_keywords k SET
           checked_on = k.checked_on || COALESCE((SELECT jsonb_object_agg(p, to_jsonb($3::timestamptz)) FROM unnest($2::text[]) AS p WHERE NOT (k.checked_on ? p)), '{}'::jsonb),
           checked_at = GREATEST(k.checked_at, $3::timestamptz)
         FROM ranked WHERE k.set_id=$1 AND k.key = ranked.key AND ranked.rn <= $4`,
        [setId, platforms, r.at, Number(r.n)],
      );
      touched += res.rowCount;
    }
    await client.query(`UPDATE aivis_runs SET summary = summary || '{"legacy":true}'::jsonb WHERE id=$1`, [r.id]);
  }
  if (rows.length && common?.length) {
    const res = await client.query(
      `UPDATE aivis_keywords k SET
         checked_on = (SELECT jsonb_object_agg(p, to_jsonb($3::timestamptz)) FROM unnest($2::text[]) AS p),
         checked_at = $3::timestamptz
       WHERE k.set_id=$1 AND k.checked_impressions IS NOT NULL AND k.checked_on = '{}'::jsonb`,
      [setId, common, rows[0].at],
    );
    touched += res.rowCount;
  }
  return touched;
}

/** VALUES lists in batches, with the parameter numbers worked out. */
function values<T>(items: T[], fixed: number, cols: (t: T) => unknown[], casts: string[]): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const tuples = items.map((t) => {
    const vs = cols(t);
    const start = fixed + params.length;
    params.push(...vs);
    return `(${vs.map((_, i) => `$${start + i + 1}::${casts[i]}`).join(",")})`;
  });
  return { sql: tuples.join(","), params };
}

/** checked_on[platform] = the newest saved result's time; checked_at the newest of all. */
async function markCheckedOn(client: Pg, setId: string, rows: Row[]): Promise<void> {
  const byPlatform = new Map<VisPlatform, Row[]>();
  for (const r of rows) byPlatform.set(r.platform, [...(byPlatform.get(r.platform) ?? []), r]);
  for (const [platform, list] of byPlatform) {
    for (let i = 0; i < list.length; i += BATCH) {
      const v = values(list.slice(i, i + BATCH), 2, (r) => [r.key, r.at], ["text", "timestamptz"]);
      // GREATEST: an older run read after a newer one never moves a keyword back in time.
      await client.query(
        `UPDATE aivis_keywords k SET
           checked_on = jsonb_set(k.checked_on, ARRAY[$2::text], to_jsonb(GREATEST((k.checked_on->>$2)::timestamptz, v.at))),
           checked_at = GREATEST(k.checked_at, v.at)
         FROM (VALUES ${v.sql}) AS v(key, at)
         WHERE k.set_id=$1 AND k.key=v.key`,
        [setId, platform, ...v.params],
      );
      await yieldNow();
    }
  }
}

/** Cited or named: upsert the mention. Neither: a mention found earlier is marked gone since. */
async function upsertMentions(client: Pg, run: { id: string; scope: string; target: string }, rows: Row[]): Promise<number> {
  const found = rows.filter((r) => r.c || r.m);
  const absent = rows.filter((r) => !r.c && !r.m);
  // The same write a result already made when it was saved (lib/geo/mentions/local recordCheckMention):
  // this pass is what catches a result from before that, and sets "gone" below.
  await writeFinds(
    client,
    found.map((r) => ({ scope: run.scope, target: run.target, key: r.key, keyword: r.keyword ?? r.key, platform: r.platform, origin: "check" as const, cited: r.c, named: r.m, position: r.p, url: r.u, excerpt: r.x, at: r.at, runId: run.id })),
  );
  for (let i = 0; i < absent.length; i += BATCH) {
    const v = values(absent.slice(i, i + BATCH), 2, (r) => [r.platform, r.key, r.at], ["text", "text", "timestamptz"]);
    await client.query(
      `UPDATE aivis_mentions m SET gone_at = GREATEST(m.gone_at, v.at)
         FROM (VALUES ${v.sql}) AS v(platform, key, at)
        WHERE m.scope=$1 AND m.target=$2 AND m.platform=v.platform AND m.key=v.key AND m.last_seen < v.at`,
      [run.scope, run.target, ...v.params],
    );
  }
  return found.length;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");

/** The target's mentions found by checks in this Brain, newest sighting first (every one: no cap). */
export async function listMentions(scope: string, target: string): Promise<CheckMention[]> {
  const client = await db();
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen, gone_at FROM aivis_mentions WHERE scope=$1 AND target=$2 ORDER BY last_seen DESC",
    [scope, target],
  );
  return rows.map((r) => ({
    key: String(r.key),
    keyword: String(r.keyword),
    platform: r.platform as VisPlatform,
    cited: !!r.cited,
    named: !!r.named,
    position: r.position == null ? null : Number(r.position),
    url: (r.url as string | null) ?? null,
    excerpt: String(r.excerpt ?? ""),
    firstFound: iso(r.first_found),
    lastSeen: iso(r.last_seen),
    goneAt: r.gone_at ? iso(r.gone_at) : null,
  }));
}

/** A competitor removed from the Brain: what its checks found goes with its checks. */
export async function deleteMentions(scope: string, target: string): Promise<number> {
  const client = await db();
  const res = await client.query("DELETE FROM aivis_mentions WHERE scope=$1 AND target=$2", [scope, target]);
  return res.rowCount;
}

const reportMemo = new Map<string, AiVisPrompt[]>();

/** One saved report's prompts, memoised by row (a saved report never changes). */
async function reportPrompts(id: string, target: string): Promise<AiVisPrompt[] | null> {
  const memo = reportMemo.get(id);
  if (memo) return memo;
  const opened = await lookUp(() => reportBundle(id, target));
  if (!opened) return null;
  const prompts = [...(opened.bundle.google?.prompts ?? []), ...(opened.bundle.chatgpt?.prompts ?? [])];
  if (reportMemo.size > 50) reportMemo.clear();
  reportMemo.set(id, prompts);
  return prompts;
}

/**
 * The prompts of a saved AI mentions database report for the target: the one picked (`reportId`), else
 * the newest — this Brain's first, else any, whatever brand or market it was saved under — or null when
 * none was ever run. Read from history: free. A failed read is an error (store lookUp): without the
 * report, the page offers to pay for one.
 */
export async function databasePrompts(scope: string, target: string, reportId?: string | null): Promise<AiVisPrompt[] | null> {
  const id = reportId || defaultReport(await lookUp(() => listReports(target, scope)))?.id;
  return id ? reportPrompts(id, target) : null;
}

/* ───────────────────────────── the Mentions tab's table and the one count ───────────────────────────── */

export type MentionFamilyFilter = "all" | "google" | "chatgpt";
export const MENTION_SORTS = ["prompt", "platform", "volume", "cited", "position", "page", "first", "last", "found"] as const;
export type MentionSort = (typeof MENTION_SORTS)[number];

/**
 * How many mentions the checks found, the same everywhere (Overview, the Mentions banner and header). A
 * mention is an answer that cites you OR names you: a keyword check whose answer cites your page counts
 * even when it never names the brand, and cited wins over named (as lib/geo/fanout/model brandOfFacts).
 */
export interface MentionCounts {
  /** Prompts (question + platform family) a check still finds you in: not gone. */
  total: number;
  /** Of `total`, the ones a check or search still finds citing you (the rest only name you). */
  totalCited: number;
  /** Of those, the ones the saved AI mentions database report does not have. 0 without a report. */
  fresh: number;
  /** Of `fresh`, the ones citing you. */
  freshCited: number;
  /** Every prompt the checks ever found you in, gone ones too (whether the checks found anything at all). */
  own: number;
  /** A real saved database report, or fetched rows, were merged. */
  database: boolean;
  /** Rows of the table that "Get every mention" fetched (they open a detail). */
  fetched: number;
  /** Rows of the table (database + checks, merged) and how many of them cite you. */
  rows: number;
  cited: number;
  /** Rows the local database's bound has dropped for this Brain + target (the page says so). */
  dropped: number;
}

/** The database's prompts as rows to join: one per folded question + family (the highest volume). */
function databaseRows(prompts: AiVisPrompt[] | null): Record<string, unknown>[] {
  const byKey = new Map<string, AiVisPrompt & { fkey: string; fam: MentionFamily }>();
  for (const p of prompts ?? []) {
    const fkey = keywordKey(p.question);
    if (!fkey) continue;
    const fam = familyOfLabel(p.platform);
    const prev = byKey.get(`${fkey}|${fam}`);
    if (!prev || (p.volume ?? 0) > (prev.volume ?? 0)) byKey.set(`${fkey}|${fam}`, { ...p, fkey, fam });
  }
  return [...byKey.values()].map((p) => ({
    fkey: p.fkey,
    fam: p.fam,
    question: String(p.question).slice(0, 700),
    platform: String(p.platform).slice(0, 60),
    model: String(p.model ?? "").slice(0, 80),
    volume: Math.round(Number(p.volume) || 0),
    cited: !!p.cited,
    cited_url: String(p.citedUrl ?? "").slice(0, 2000),
    position: typeof p.position === "number" ? p.position : null,
    sources: Math.round(Number(p.sources) || 0),
  }));
}

/** SQL CASE over constant labels (never input). */
const labelCase = (col: string, labels: Record<string, string>) =>
  `CASE ${col} ${Object.entries(labels)
    .map(([k, v]) => `WHEN '${k}' THEN '${v.replace(/'/g, "''")}'`)
    .join(" ")} ELSE ${col} END`;

/**
 * The check mentions, grouped by folded question + platform family (AI Mode and AI Overviews are both
 * Google's), joined with the database's rows (a saved report's prompts and what "Get every mention"
 * fetched): "both", "check" or "database" per row. In SQL, so a set of any size counts, sorts and pages
 * without loading every mention.
 */
const MERGED_SQL = `
  WITH m AS (
    SELECT key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen, gone_at, origins,
           CASE WHEN platform IN ('ai_mode','ai_overview') THEN 'google' ELSE platform END AS fam
      FROM aivis_mentions WHERE scope=$1 AND target=$2
  ),
  -- One pass: the group's totals as window aggregates, then its best row by DISTINCT ON. Grouping and
  -- picking the best row separately and joining them back left the join to a planner with no
  -- statistics (PGlite never runs ANALYZE), which nested-looped: 6,500 mentions took 6 s, and with one
  -- connection the whole app waited.
  -- Cited and named are what the platforms still find (a citation a later check no longer saw is gone,
  -- and never makes the row read "Cited" while another platform only names you); a row every platform
  -- has lost keeps what it was.
  own AS (
    SELECT DISTINCT ON (key, fam) key, fam, keyword, platform AS best_platform, cited AS best_cited, position AS best_pos,
           url AS best_url, excerpt,
           array_agg(platform) OVER g AS platforms,
           CASE WHEN bool_and(gone_at IS NOT NULL) OVER g THEN bool_or(cited) OVER g ELSE bool_or(cited AND gone_at IS NULL) OVER g END AS any_cited,
           CASE WHEN bool_and(gone_at IS NOT NULL) OVER g THEN bool_or(named) OVER g ELSE bool_or(named AND gone_at IS NULL) OVER g END AS any_named,
           min(first_found) OVER g AS first_found, max(last_seen) OVER g AS last_seen, bool_and(gone_at IS NOT NULL) OVER g AS gone,
           bit_or(origins) OVER g AS origins
      FROM m
    WINDOW g AS (PARTITION BY key, fam ORDER BY platform ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
     ORDER BY key, fam, (gone_at IS NULL) DESC, cited DESC, position ASC NULLS LAST, last_seen DESC
  ),
  f AS (
    SELECT fkey, CASE WHEN platform = 'chat_gpt' THEN 'chatgpt' ELSE 'google' END AS fam, question,
           CASE WHEN platform = 'chat_gpt' THEN 'ChatGPT' ELSE 'Google AI' END AS platform, model_name AS model,
           ai_search_volume AS volume, cited_url IS NOT NULL AS cited, COALESCE(cited_url, '') AS cited_url,
           cited_rank::int AS position, source_count::int AS sources, named, excerpt,
           COALESCE(first_response_at, first_seen) AS first_at, COALESCE(last_response_at, last_seen) AS last_at, full_row AS fetched
      FROM aivis_db_mentions WHERE scope=$1 AND target=$2
  ),
  r AS (
    SELECT fkey, fam, question, platform, model, volume, cited, cited_url, position, sources, false AS named, ''::text AS excerpt,
           NULL::timestamptz AS first_at, NULL::timestamptz AS last_at, false AS fetched
      FROM jsonb_to_recordset($3::jsonb)
        AS x(fkey text, fam text, question text, platform text, model text, volume int, cited boolean, cited_url text, position int, sources int)
  ),
  -- The database's side, one row per question + family, in the same one pass as own: the row that cites
  -- you, then a fetched row over a report's prompt.
  d AS (
    SELECT DISTINCT ON (fkey, fam) fkey, fam, question, platform, model, cited, cited_url, position, sources, excerpt,
           max(volume) OVER g AS volume, bool_or(named) OVER g AS named, bool_or(fetched) OVER g AS fetched,
           min(first_at) OVER g AS first_at, max(last_at) OVER g AS last_at
      FROM (SELECT * FROM f UNION ALL SELECT * FROM r) u
    WINDOW g AS (PARTITION BY fkey, fam ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
     ORDER BY fkey, fam, cited DESC, fetched DESC, volume DESC NULLS LAST
  ),
  merged AS (
    SELECT COALESCE(d.question, o.keyword) AS question,
           COALESCE(d.fam, o.fam) AS fam,
           COALESCE(d.fkey, o.key) AS fkey,
           COALESCE(d.fetched, false) AS has_detail,
           CASE WHEN d.fkey IS NOT NULL AND o.key IS NOT NULL THEN 'both' WHEN d.fkey IS NOT NULL THEN 'database' ELSE 'check' END AS found,
           CASE WHEN d.fkey IS NOT NULL THEN d.platform
                WHEN cardinality(o.platforms) > 1 THEN ${labelCase("o.fam", FAMILY_LABEL)}
                ELSE ${labelCase("o.best_platform", PLATFORM_LABEL)} END AS label,
           COALESCE(o.platforms, ARRAY[]::text[]) AS platforms,
           COALESCE(d.model, '') AS model, d.volume,
           (COALESCE(d.cited, false) OR COALESCE(o.any_cited, false)) AS cited,
           (COALESCE(o.any_named, false) OR COALESCE(d.named, false)) AS named,
           CASE WHEN o.best_cited THEN o.best_pos ELSE d.position END AS position,
           CASE WHEN o.best_cited AND o.best_url IS NOT NULL THEN o.best_url ELSE COALESCE(d.cited_url, '') END AS cited_url,
           COALESCE(d.sources, 0) AS sources, COALESCE(NULLIF(o.excerpt, ''), d.excerpt, '') AS excerpt,
           LEAST(o.first_found, d.first_at) AS first_found, GREATEST(o.last_seen, d.last_at) AS last_seen, COALESCE(o.gone, false) AS gone,
           COALESCE(o.origins, 0) AS origins, d.fkey IS NOT NULL AS in_db,
           -- The checks' and searches' own finding, whatever the database says: they cite you.
           COALESCE(o.any_cited, false) AS own_cited
      FROM d FULL OUTER JOIN own o ON o.key = d.fkey AND o.fam = d.fam
  )`;

const SORT_SQL: Record<MentionSort, string> = {
  prompt: "lower(question)",
  platform: "label",
  volume: "volume",
  cited: "(CASE WHEN cited THEN 2 WHEN named THEN 1 ELSE 0 END)",
  position: "position",
  page: "regexp_replace(cited_url, '^https?://[^/]+', '')",
  first: "first_found",
  last: "last_seen",
  // Found by both, then a check's find (new ones first), then the database's.
  found: "(CASE found WHEN 'both' THEN 2 WHEN 'check' THEN 1 ELSE 0 END + CASE WHEN found = 'check' AND NOT gone AND $4::boolean THEN 0.5 ELSE 0 END)",
};

/**
 * The search box's input as a plain string to look for: folded the way a question's key is, control
 * characters gone, clipped. It only ever reaches SQL as a bound value inside strpos: no LIKE, so % and _
 * are ordinary characters, and no search syntax.
 */
export function searchTerm(raw: unknown): string {
  return keywordKey(String(raw ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ")).slice(0, 200);
}

/**
 * A row matches on its folded question, cited URL, answer excerpt, platform or where it was found. Over
 * the one merged pass, so a search costs what the table costs (about 200 ms a statement at 60,000 rows,
 * measured) and its rows carry the same merged tags as the table's.
 */
const SEARCH_SQL = `(strpos(fkey, $6) > 0 OR strpos(lower(cited_url), $6) > 0 OR strpos(lower(excerpt), $6) > 0 OR strpos(lower(label), $6) > 0
    OR strpos(concat_ws(' ', CASE WHEN origins & ${ORIGIN_BIT.check} > 0 THEN 'keyword check' END, CASE WHEN origins & ${ORIGIN_BIT.fanout} > 0 THEN 'get fan-out fanout' END,
         CASE WHEN origins & ${ORIGIN_BIT.responses} > 0 THEN 'ai responses' END, CASE WHEN origins & ${ORIGIN_BIT.ai_mode} > 0 THEN 'serp ai mode' END, CASE WHEN in_db THEN 'ai mentions database' END), $6) > 0)`;

/** A row of the merged statement as the table and the exports read it. */
function mergedRow(r: Record<string, unknown>, real: boolean): MergedPrompt {
  const found = String(r.found) as MergedPrompt["found"];
  const gone = !!r.gone;
  return {
    question: String(r.question ?? ""),
    platform: String(r.label ?? ""),
    model: String(r.model ?? ""),
    volume: r.volume == null ? 0 : Number(r.volume),
    cited: !!r.cited,
    citedUrl: String(r.cited_url ?? ""),
    position: r.position == null ? null : Number(r.position),
    sources: Number(r.sources ?? 0),
    found,
    // New = a check's find the database lacks AND still found: never "New" and "not found" at once.
    isNew: found === "check" && real && !gone,
    named: !!r.named,
    checkPlatforms: (Array.isArray(r.platforms) ? r.platforms : []).map(String) as VisPlatform[],
    excerpt: String(r.excerpt ?? ""),
    firstFound: r.first_found ? iso(r.first_found) : null,
    lastSeen: r.last_seen ? iso(r.last_seen) : null,
    gone,
    fkey: String(r.fkey ?? ""),
    fam: String(r.fam ?? ""),
    hasDetail: !!r.has_detail,
    origins: originsOf(Number(r.origins ?? 0), !!r.in_db),
  };
}

/**
 * The rows' order. It ends in a fully unique tail (fkey, fam): with only ties broken on lower(question),
 * two rows that tie can swap between pages, so one repeats and another never shows. Unsorted: the
 * database's order (AI volume), then the checks' finds, newest first.
 */
function orderOf(opts: { sort?: string; dir?: string }): string {
  const col = (MENTION_SORTS as readonly string[]).includes(String(opts.sort)) ? (opts.sort as MentionSort) : null;
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  return `${col ? `${SORT_SQL[col]} ${dir} NULLS LAST, lower(question)` : "volume DESC NULLS LAST, last_seen DESC NULLS LAST, lower(question)"}, fkey, fam`;
}

/**
 * Rows the user's own checks and searches still find citing them (cited counts as a mention whether or
 * not the answer names the brand): the Mentions tab's "Mention Keywords" lists them next to the
 * database's keywords.
 */
const OWN_CITED_SQL = "(found <> 'database' AND own_cited AND NOT gone)";

/** The Mentions tab's "Prompts mentioning {brand}": one sorted page of the merged rows, and the counts. */
export async function mentionsTable(
  scope: string,
  target: string,
  opts: {
    family?: MentionFamilyFilter;
    sort?: string;
    dir?: string;
    page?: number;
    size?: number;
    database?: AiVisPrompt[] | null;
    reportId?: string | null;
    q?: string | null;
    countsOnly?: boolean;
    /** Only the rows your own checks and searches still find citing you (OWN_CITED_SQL). */
    ownCited?: boolean;
  } = {},
): Promise<{ rows: MergedPrompt[]; page: number; pages: number; total: number; counts: MentionCounts }> {
  const client = await db();
  const database = opts.database === undefined ? await databasePrompts(scope, target, opts.reportId) : opts.database;
  // New = a check's find the database lacks: "the database" is a saved report or what was fetched from it.
  const real = !!database || (await hasStored(client, scope, target));
  const fam = opts.family === "google" || opts.family === "chatgpt" ? opts.family : null;
  const q = searchTerm(opts.q);
  const params = [scope, target, JSON.stringify(databaseRows(database)), real, fam, ...(q ? [q] : [])];
  const famWhere = "($5::text IS NULL OR fam = $5::text)";
  const match = `${q ? SEARCH_SQL : "true"}${opts.ownCited ? ` AND ${OWN_CITED_SQL}` : ""}`;
  const counted = await client.query<{ total: string; total_cited: string; fresh: string; fresh_cited: string; own: string; rows: string; cited: string; fetched: string; matched: string }>(
    `${MERGED_SQL}
     SELECT count(*) FILTER (WHERE found <> 'database' AND NOT gone)::text AS total,
            count(*) FILTER (WHERE found <> 'database' AND NOT gone AND own_cited)::text AS total_cited,
            count(*) FILTER (WHERE found = 'check' AND NOT gone AND $4::boolean)::text AS fresh,
            count(*) FILTER (WHERE found = 'check' AND NOT gone AND $4::boolean AND own_cited)::text AS fresh_cited,
            count(*) FILTER (WHERE found <> 'database')::text AS own,
            count(*)::text AS rows,
            count(*) FILTER (WHERE cited)::text AS cited,
            count(*) FILTER (WHERE has_detail)::text AS fetched,
            count(*) FILTER (WHERE ${match})::text AS matched
       FROM merged WHERE ${famWhere}`,
    params,
  );
  const c = counted.rows[0];
  const counts: MentionCounts = {
    total: Number(c?.total ?? 0),
    totalCited: Number(c?.total_cited ?? 0),
    fresh: Number(c?.fresh ?? 0),
    freshCited: Number(c?.fresh_cited ?? 0),
    own: Number(c?.own ?? 0),
    database: real,
    fetched: Number(c?.fetched ?? 0),
    rows: Number(c?.rows ?? 0),
    cited: Number(c?.cited ?? 0),
    dropped: await droppedCount(client, scope, target),
  };
  // The poll of the Overview's numbers: no page to read.
  if (opts.countsOnly) return { rows: [], page: 1, pages: 1, total: Number(c?.matched ?? 0), counts };
  const size = Math.min(500, Math.max(1, Math.floor(Number(opts.size)) || 50));
  const total = Number(c?.matched ?? 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Math.floor(Number(opts.page)) || 1), pages);
  const order = orderOf(opts);
  const { rows } = await client.query<Record<string, unknown>>(
    `${MERGED_SQL}
     SELECT *, $4::boolean AS db_real FROM merged WHERE ${famWhere} AND ${match} ORDER BY ${order} LIMIT ${size} OFFSET ${(page - 1) * size}`,
    params,
  );
  return {
    rows: rows.map((r) => mergedRow(r, real)),
    page,
    pages,
    total,
    counts,
  };
}

/** The Overview's "N more found by your keyword checks": the same counts as the Mentions tab's (every family). */
export async function mentionSummary(scope: string, target: string): Promise<MentionCounts> {
  return (await mentionsTable(scope, target, { countsOnly: true })).counts;
}

/* ───────────────────────────── the export: every row, without holding the one connection ───────────────────────────── */

/** Rows read per statement of an export; the event loop and other requests get a turn between them. */
export const EXPORT_BATCH = 1000;
let exportSeq = 0;

/**
 * Every row of the table in its order, batch by batch. The merge runs ONCE, into a temporary table: paging
 * it with OFFSET re-ran the merge per page, and with one connection a 20,000-row walk held the whole app for
 * 17 s. Each batch after that is a short indexed read, so a CSV of every row (the caps allow 105,000) leaves
 * other requests running. The temporary table goes when the export ends or the download is cancelled.
 */
export async function* exportMentions(
  scope: string,
  target: string,
  opts: { family?: MentionFamilyFilter; sort?: string; dir?: string; reportId?: string | null; q?: string | null; batch?: number; ownCited?: boolean } = {},
): AsyncGenerator<{ rows: MergedPrompt[]; total: number }, void, void> {
  const client = await db();
  const database = await databasePrompts(scope, target, opts.reportId);
  const real = !!database || (await hasStored(client, scope, target));
  const fam = opts.family === "google" || opts.family === "chatgpt" ? opts.family : null;
  const q = searchTerm(opts.q);
  const params = [scope, target, JSON.stringify(databaseRows(database)), real, fam, ...(q ? [q] : [])];
  const name = `mentions_export_${process.pid}_${++exportSeq}`;
  const batch = Math.max(1, opts.batch ?? EXPORT_BATCH);
  try {
    await client.query(
      `CREATE TEMP TABLE ${name} AS ${MERGED_SQL}
       SELECT row_number() OVER (ORDER BY ${orderOf(opts)}) AS rn, merged.*, $4::boolean AS db_real FROM merged WHERE ($5::text IS NULL OR fam = $5::text) AND ${q ? SEARCH_SQL : "true"}${opts.ownCited ? ` AND ${OWN_CITED_SQL}` : ""}`,
      params,
    );
    await client.query(`CREATE INDEX ON ${name} (rn)`);
    const { rows: counted } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${name}`);
    const total = Number(counted[0]?.n ?? 0);
    for (let after = 0; ; after += batch) {
      const { rows } = await client.query<Record<string, unknown>>(`SELECT * FROM ${name} WHERE rn > $1 AND rn <= $2 ORDER BY rn`, [after, after + batch]);
      if (!rows.length) break;
      yield { rows: rows.map((r) => mergedRow(r, real)), total };
      await yieldNow();
    }
  } finally {
    await client.query(`DROP TABLE IF EXISTS ${name}`).catch(() => undefined);
  }
}
