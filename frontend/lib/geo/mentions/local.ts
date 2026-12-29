/**
 * The local mentions database's way in. Server-only. Every mention the app sees goes into aivis_mentions
 * as it is found, whatever found it, tagged with where (origins):
 *
 *  - a keyword check, the moment its result is saved (recordCheckMention, one call in the runner), so a
 *    mention is there and outlives pruneOldChecks even if nobody opens AI Visibility again;
 *  - Get fan-out, AI Responses (Google AI Mode's answer too) and the SERP Analyzer's AI Mode view
 *    (recordAnswerMention, one call where each gets its answer);
 *  - "Get every mention" keeps its heavier rows in aivis_db_mentions (./store); findings.ts merges both.
 *
 * The rules, for every source. Only the property's own brand and domain count, never someone else's text
 * as yours. A citation is not a name and a name is not a citation: the name is looked for in the answer's
 * WORDS (its links' targets removed), the citation in its sources. An answer without a mention adds
 * nothing. And recording can never fail or slow what it records from: nothing here throws, and an answer
 * waits for nothing (its write queues behind the database and the response goes ahead).
 *
 * Bounded per Brain + target (LOCAL_ROWS_KEPT), oldest-seen first; what was dropped is counted so the page
 * can say so. syncLocal copies what was found before this existed, once.
 */

import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg, type Pg } from "@/lib/db/pg";
import { listFanoutAnswers } from "@/lib/geo/fanout/store";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { brandFromDomain } from "@/lib/geo/aivis-demo";
import { isSampleAnswer } from "@/lib/geo/ai-responses";
import type { AiVisBundle } from "@/lib/geo/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { excerptOf, factsOf, plainText, whoOf, type SourceIn } from "@/lib/geo/visibility/parse";
import type { CheckFacts, VisPlatform, VisRun } from "@/lib/geo/visibility/types";
import { wellFormed } from "./parse";
import { listReports, reportBundle } from "./reports";
import { noteDropped, storeReportPrompts } from "./store";
import { LOCAL_ROWS_KEPT, ORIGIN_BIT, type MentionOrigin } from "./types";

type LocalOrigin = Exclude<MentionOrigin, "database">;

/** One keyword × platform where an answer cited or named the target. */
export interface LocalFind {
  scope: string;
  target: string;
  /** Folded question: the same key the keyword checks use. */
  key: string;
  keyword: string;
  platform: VisPlatform;
  origin: LocalOrigin;
  cited: boolean;
  named: boolean;
  position: number | null;
  url: string | null;
  excerpt: string;
  at: string;
  runId?: string | null;
}

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
const safe = (v: unknown, max: number): string => wellFormed(String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max));

/** Rows past the bound before a prune runs, so a busy set isn't counted on every write. */
const SLACK = 1000;
/** Rows one prune deletes at most: a request never waits on a huge delete. */
const PRUNE_MAX = 5000;
const BATCH = 300;

type G = typeof globalThis & {
  __rnLocalMentionCounts?: Map<string, number>;
  __rnLocalMentionWrites?: Set<Promise<unknown>>;
  __rnLocalBackfills?: Map<string, Promise<void>>;
  __rnLocalBackfilled?: Set<string>;
};
const g = globalThis as G;
const counts = (): Map<string, number> => (g.__rnLocalMentionCounts ??= new Map());
const writes = (): Set<Promise<unknown>> => (g.__rnLocalMentionWrites ??= new Set());
const backfills = (): Map<string, Promise<void>> => (g.__rnLocalBackfills ??= new Map());
const backfilled = (): Set<string> => (g.__rnLocalBackfilled ??= new Set());

let cap = LOCAL_ROWS_KEPT;
let slack = SLACK;
/** Tests: a small bound. Inert in production. */
export function setLocalCapForTest(rows: number | null, over = 0): void {
  if (process.env.NODE_ENV === "production") return;
  cap = rows ?? LOCAL_ROWS_KEPT;
  slack = rows == null ? SLACK : over;
  counts().clear();
}

/** Tests: wait for the writes that were started and not waited for. */
export async function settleMentionWrites(): Promise<void> {
  while (writes().size) await Promise.allSettled([...writes()]);
}

/** Tests: forget that a Brain's one-time copy ran in this process (the state row still says so). */
export function forgetBackfillForTest(): void {
  backfilled().clear();
}

function track<T>(job: Promise<T>): Promise<T> {
  writes().add(job);
  void job.finally(() => writes().delete(job)).catch(() => undefined);
  return job;
}

/**
 * One statement can't touch a row twice, so a batch holds each row once: the newest sighting's details,
 * the earliest time, every origin.
 */
function onePerRow(finds: LocalFind[]): (LocalFind & { mask: number; firstAt: string })[] {
  const byRow = new Map<string, LocalFind & { mask: number; firstAt: string }>();
  for (const f of finds) {
    const id = `${f.scope}\u0000${f.target}\u0000${f.platform}\u0000${f.key}`;
    const prev = byRow.get(id);
    const at = new Date(f.at).getTime();
    if (!prev) {
      byRow.set(id, { ...f, mask: ORIGIN_BIT[f.origin], firstAt: f.at });
      continue;
    }
    const newer = at >= new Date(prev.at).getTime();
    const firstAt = at < new Date(prev.firstAt).getTime() ? f.at : prev.firstAt;
    byRow.set(id, { ...(newer ? f : prev), mask: prev.mask | ORIGIN_BIT[f.origin], firstAt });
  }
  return [...byRow.values()];
}

/**
 * Upsert finds: the newer sighting wins the details, first/last seen only widen, a sighting after "gone"
 * revives the row, and the row remembers every origin it was ever seen by. Throws: callers that must not
 * fail use the record* functions below.
 */
export async function writeFinds(client: Pg, finds: LocalFind[]): Promise<void> {
  const rows = onePerRow(finds);
  const touched = new Map<string, { scope: string; target: string; n: number }>();
  for (let i = 0; i < rows.length; i += BATCH) {
    const params: unknown[] = [];
    const tuples = rows.slice(i, i + BATCH).map((f) => {
      const vals: [unknown, string][] = [
        [f.scope, "text"],
        [f.target, "text"],
        [f.key, "text"],
        [safe(f.keyword, 700), "text"],
        [f.platform, "text"],
        [f.cited, "boolean"],
        [f.named, "boolean"],
        [f.position == null ? null : Math.min(32_767, Math.max(0, Math.round(f.position))), "smallint"],
        [f.url ? wellFormed(String(f.url).slice(0, 2000)) : null, "text"],
        [safe(f.excerpt, 300), "text"],
        [f.runId ?? null, "text"],
        [f.at, "timestamptz"],
        [f.firstAt, "timestamptz"],
        [f.mask, "smallint"],
      ];
      return `(${vals
        .map(([v, cast]) => {
          params.push(v);
          return `$${params.length}::${cast}`;
        })
        .join(",")})`;
    });
    await client.query(
      `INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, url, excerpt, run_id, first_found, last_seen, origins)
       SELECT v.scope, v.target, v.key, v.keyword, v.platform, v.cited, v.named, v.position, v.url, v.excerpt, v.run_id, v.first_at, v.at, v.origins
         FROM (VALUES ${tuples.join(",")}) AS v(scope, target, key, keyword, platform, cited, named, position, url, excerpt, run_id, at, first_at, origins)
       ON CONFLICT (scope, target, platform, key) DO UPDATE SET
         keyword  = EXCLUDED.keyword,
         cited    = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN EXCLUDED.cited ELSE aivis_mentions.cited END,
         named    = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN EXCLUDED.named ELSE aivis_mentions.named END,
         position = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN EXCLUDED.position ELSE aivis_mentions.position END,
         url      = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN EXCLUDED.url ELSE aivis_mentions.url END,
         excerpt  = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN EXCLUDED.excerpt ELSE aivis_mentions.excerpt END,
         run_id   = CASE WHEN EXCLUDED.last_seen >= aivis_mentions.last_seen THEN COALESCE(EXCLUDED.run_id, aivis_mentions.run_id) ELSE aivis_mentions.run_id END,
         first_found = LEAST(aivis_mentions.first_found, EXCLUDED.first_found),
         last_seen   = GREATEST(aivis_mentions.last_seen, EXCLUDED.last_seen),
         gone_at  = CASE WHEN aivis_mentions.gone_at > EXCLUDED.last_seen THEN aivis_mentions.gone_at ELSE NULL END,
         origins  = aivis_mentions.origins | EXCLUDED.origins`,
      params,
    );
    if (i + BATCH < rows.length) await yieldNow();
  }
  for (const f of rows) {
    const id = `${f.scope}\u0000${f.target}`;
    const t = touched.get(id) ?? { scope: f.scope, target: f.target, n: 0 };
    t.n += 1;
    touched.set(id, t);
  }
  for (const [id, t] of touched) await boundAfterWrite(client, id, t.scope, t.target, t.n);
}

async function boundAfterWrite(client: Pg, id: string, scope: string, target: string, written: number): Promise<void> {
  const known = counts().get(id);
  if (known !== undefined && known + written <= cap + slack) {
    // An update counts too here: an overestimate, corrected by the exact count below.
    counts().set(id, known + written);
    return;
  }
  const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM aivis_mentions WHERE scope=$1 AND target=$2", [scope, target]);
  const n = Number(rows[0]?.n ?? 0);
  counts().set(id, n);
  if (n <= cap + slack) return;
  const res = await client.query(
    `DELETE FROM aivis_mentions WHERE ctid IN (
       SELECT ctid FROM aivis_mentions WHERE scope=$1 AND target=$2 ORDER BY last_seen ASC LIMIT $3)`,
    [scope, target, Math.min(n - cap, PRUNE_MAX)],
  );
  counts().set(id, n - res.rowCount);
  await noteDropped(client, scope, target, res.rowCount);
}

/**
 * A keyword check's result, as soon as it is saved. One indexed upsert, only for a result that cited or
 * named the target; the findings pass at the end of the run (and before reads) then finds it already
 * there. Whatever goes wrong here is logged, and the run carries on: the check itself is saved.
 */
export async function recordCheckMention(run: Pick<VisRun, "id" | "scope" | "target" | "setId">, platform: VisPlatform, key: string, facts: CheckFacts): Promise<void> {
  if (!facts.c && !facts.m) return;
  try {
    const client = await pg();
    if (!client) return;
    const { rows } = await client.query<{ keyword: string }>("SELECT keyword FROM aivis_keywords WHERE set_id=$1 AND key=$2", [run.setId, key]);
    await writeFinds(client, [
      {
        scope: run.scope,
        target: run.target,
        key,
        keyword: rows[0]?.keyword ?? key,
        platform,
        origin: "check",
        cited: !!facts.c,
        named: !!facts.m,
        position: facts.p ?? null,
        url: facts.y?.[0] ?? null,
        excerpt: facts.x ?? "",
        at: new Date().toISOString(),
        runId: run.id,
      },
    ]);
  } catch (err) {
    console.error("[mentions] could not record a check's mention:", (err as Error)?.message ?? err);
  }
}

/** The Brain an answer is for. */
export interface MentionBrain {
  scope: string;
  target: string;
  /** The target's brand; else its keyword set's, else the domain's first word. */
  brand?: string;
}

export interface AnswerSeen {
  question: string;
  platform: VisPlatform;
  origin: LocalOrigin;
  /** The answer as it came: Markdown, links and all. */
  text: string;
  sources: SourceIn[];
  at?: string | Date;
}

/**
 * The find in one answer, or null when it mentions nothing. Pure. The name is looked for in the answer's
 * words with its links' targets removed: Google AI Mode and others carry every citation as a link, and a
 * cited page must not read as a name. The citation is looked for in the sources only.
 */
export function findOfAnswer(brain: MentionBrain & { brand: string }, a: AnswerSeen): LocalFind | null {
  const keyword = safe(a.question, 700);
  const key = keywordKey(keyword);
  if (!key) return null;
  const who = whoOf(brain.target, brain.brand);
  const words = plainText(a.text);
  const facts = factsOf({ answered: true, text: words, sources: a.sources ?? [], who });
  if (!facts.c && !facts.m) return null;
  const at = a.at ? new Date(a.at) : new Date();
  return {
    scope: brain.scope,
    target: brain.target,
    key,
    keyword,
    platform: a.platform,
    origin: a.origin,
    cited: facts.c,
    named: facts.m,
    position: facts.p,
    url: facts.y[0] ?? null,
    excerpt: excerptOf(a.text, who),
    at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
  };
}

async function brandOf(client: Pg, brain: MentionBrain): Promise<string> {
  if (brain.brand?.trim()) return brain.brand.trim();
  const { rows } = await client.query<{ brand: string }>("SELECT brand FROM aivis_sets WHERE scope=$1 AND target=$2 LIMIT 1", [brain.scope, brain.target]);
  return rows[0]?.brand?.trim() || brandFromDomain(brain.target);
}

/**
 * An answer the app just got. Started and not waited for: the caller's response doesn't wait on the
 * database, and nothing here can fail it. Returns the write for the callers (tests) that want it.
 */
export function recordAnswerMention(brain: MentionBrain | null, a: AnswerSeen): Promise<void> {
  if (!brain?.target) return Promise.resolve();
  return track(
    (async () => {
      try {
        await yieldNow();
        const client = await pg();
        if (!client) return;
        const find = findOfAnswer({ ...brain, brand: await brandOf(client, brain) }, a);
        if (find) await writeFinds(client, [find]);
      } catch (err) {
        console.error("[mentions] could not record an answer's mention:", (err as Error)?.message ?? err);
      }
    })(),
  );
}

/** The header property's Brain for this request, or null with none (no property: no brand to look for). */
export async function brainOfRequest(explicit?: string | null): Promise<MentionBrain | null> {
  const selected = explicit?.trim() || (await selectedPropertyFromCookie().catch(() => null));
  return brainOfProperty(selected);
}

export function brainOfProperty(property: string | null | undefined): MentionBrain | null {
  if (!property) return null;
  const scope = brainScopeOf(property);
  const target = scope.split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target) ? { scope, target } : null;
}

/** The visibility platform behind a fan-out engine. The predicted Google list has no answer: nothing. */
export const platformOfEngine = (engine: FanoutEngine): VisPlatform | null => (engine === "google_predicted" ? null : engine);

/** The visibility platform behind an AI Responses provider. */
export const platformOfProvider = (provider: string): VisPlatform | null =>
  provider === "chat_gpt" ? "chatgpt" : provider === "ai_mode" ? "ai_mode" : provider === "gemini" || provider === "claude" || provider === "perplexity" ? provider : null;

/** A saved report's prompts into the one store, not waited for. */
export function recordReport(scope: string, bundle: AiVisBundle, at: Date = new Date()): Promise<void> {
  if (bundle.demo) return Promise.resolve();
  return track(
    (async () => {
      try {
        await yieldNow();
        await storeReportPrompts(scope, bundle.domain, bundle, at);
      } catch (err) {
        console.error("[mentions] could not store a report's prompts:", (err as Error)?.message ?? err);
      }
    })(),
  );
}

/* ───────────────────────────── the one-time copy of what was found before this existed ───────────────────────────── */

/** History rows listed per step of the copy; each row is then read on its own, because they are large. */
let copyPage = 500;
/** Tests: a small page, so "every row, not the newest few" is cheap to show. */
export function setCopyPageForTest(rows: number | null): void {
  if (process.env.NODE_ENV === "production") return;
  copyPage = rows ?? 500;
}

/* The demo answer AI Responses saves without a login is never a mention: isSampleAnswer (lib/geo/ai-responses),
   one check for both. It also copes with saved runs whose sources aren't a list. */

/**
 * Copies, once per Brain + target: this Brain's saved reports' prompts, and, for the property's own site,
 * its stored Get fan-out answers and its saved AI Responses and SERP AI Mode runs, whose text is stored.
 * Keyword checks copy themselves (findings.ts recordFindings reads every run's stored rows).
 *
 * Not recoverable: keyword checks an older version pruned (their rows are gone, only their counts survive);
 * predicted fan-out lists (no answer); runs saved with no property selected (no Brain, no brand to look
 * for); anything a dedupe already replaced or a bound already dropped; and AI Responses answers whose
 * page was closed before its bundle was saved.
 */
async function copyOnce(scope: string, target: string, own: boolean): Promise<void> {
  const client = await pg();
  if (!client) return;
  const state = await client.query("SELECT 1 FROM aivis_mention_state WHERE scope=$1 AND target=$2 AND backfilled_at IS NOT NULL", [scope, target]);
  if (state.rows.length) return;
  for (const row of await listReports(target, scope)) {
    if (row.otherBrain) continue;
    const opened = await reportBundle(row.id, target);
    if (opened) await storeReportPrompts(scope, target, opened.bundle, new Date(opened.at));
    await yieldNow();
  }
  if (own && scope) {
    const brain = { scope, target, brand: await brandOf(client, { scope, target }) };
    const finds = new Map<string, LocalFind>();
    const keep = (find: LocalFind | null) => {
      if (!find) return;
      const id = `${find.platform}|${find.key}|${find.origin}`;
      const prev = finds.get(id);
      if (!prev || prev.at < find.at) finds.set(id, find);
    };
    for (const a of await listFanoutAnswers(scope)) {
      const platform = platformOfEngine(a.engine);
      if (platform) keep(findOfAnswer(brain, { question: a.keyword, platform, origin: "fanout", text: a.text, sources: a.citations, at: a.createdAt }));
    }
    // Every row, a page at a time, yielding between: a long history never holds the one connection.
    let cursor: { at: string; id: string } | null = null;
    for (;;) {
      const { rows }: { rows: { id: string; tool: string; at: string }[] } = await client.query<{ id: string; tool: string; at: string }>(
        `SELECT id, tool, created_at::text AS at FROM history WHERE COALESCE(scope,'')=$1 AND (tool='airesponses' OR (tool='serp' AND engine='ai_mode'))
           ${cursor ? "AND (created_at, id) < ($2::timestamptz, $3::text)" : ""}
         ORDER BY created_at DESC, id DESC LIMIT ${copyPage}`,
        cursor ? [scope, cursor.at, cursor.id] : [scope],
      );
      if (!rows.length) break;
      for (const { id, tool } of rows) {
        const { rows: one } = await client.query<{ data: Record<string, unknown>; query: string; created_at: unknown }>("SELECT data, query, created_at FROM history WHERE id=$1", [id]);
        const row = one[0];
        if (!row) continue;
        const data = (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as Record<string, unknown> | null;
        const at = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
        if (tool === "airesponses") {
          const bundle = data?.bundle as { prompt?: string; answers?: { provider?: string; answer?: string; sources?: { url?: string }[] }[] } | undefined;
          for (const a of bundle?.answers ?? []) {
            const platform = platformOfProvider(String(a?.provider));
            if (platform && a && !isSampleAnswer(a)) keep(findOfAnswer(brain, { question: String(bundle?.prompt ?? ""), platform, origin: "responses", text: String(a.answer ?? ""), sources: Array.isArray(a.sources) ? a.sources : [], at }));
          }
        } else {
          const report = data?.report as { demo?: boolean; keyword?: string; aiMode?: { markdown?: string; references?: { url?: string; domain?: string }[] } } | undefined;
          if (report?.aiMode && !report.demo) keep(findOfAnswer(brain, { question: String(row.query || report.keyword || ""), platform: "ai_mode", origin: "ai_mode", text: String(report.aiMode.markdown ?? ""), sources: Array.isArray(report.aiMode.references) ? report.aiMode.references : [], at }));
        }
        await yieldNow();
      }
      const last: { id: string; at: string } = rows[rows.length - 1];
      cursor = { at: last.at, id: last.id };
      if (rows.length < copyPage) break;
    }
    // writeFinds keeps one per row: the newest sighting's details and every origin.
    await writeFinds(client, [...finds.values()]);
  }
  await client.query(
    `INSERT INTO aivis_mention_state (scope, target, backfilled_at) VALUES ($1,$2,now())
     ON CONFLICT (scope, target) DO UPDATE SET backfilled_at = now()`,
    [scope, target],
  );
}

/**
 * For page reads: make sure the one-time copy has run or is running, and wait at most `waitMs` for it.
 * The page then says "bringing your earlier finds in" and asks again: a request never waits out the copy.
 */
export async function syncLocal(scope: string, target: string, own: boolean, waitMs = 700): Promise<{ catchingUp: boolean }> {
  const id = `${scope}\u0000${target}`;
  if (backfilled().has(id)) return { catchingUp: false };
  let job = backfills().get(id);
  if (!job) {
    job = track(
      copyOnce(scope, target, own)
        .then(() => {
          backfilled().add(id);
        })
        .catch((err) => {
          // Tried again on a later read.
          console.error("[mentions] could not copy earlier finds:", (err as Error)?.message ?? err);
        })
        .finally(() => {
          backfills().delete(id);
        }),
    );
    backfills().set(id, job);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([job.then(() => true), new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), waitMs)))]);
  if (timer) clearTimeout(timer);
  return { catchingUp: !done };
}
