/**
 * The Grounding page's read side. Server-only.
 *
 * Rows come from the AI Visibility checks still stored for the property's own keyword set — the
 * NEWEST done check per keyword × platform across the set's runs (a "next 50" batch checks other
 * keywords than the run before it, so the latest run alone would hide the earlier batch) — and
 * from the on-demand answers the Queries tab stored (F1's fanout_answers). Reading 200,000 checks'
 * facts is the slow part, so they are kept in memory per set until another answer comes back.
 *
 * Free: reads only. The Knowledge Base passage is a keyword search (queryVector: null), so no
 * embeddings key is spent.
 */

import { pg } from "@/lib/db/pg";
import { listFanoutAnswers } from "@/lib/geo/fanout/store";
import type { FanoutAnswer } from "@/lib/geo/fanout/types";
import { keywordKey as keyOf } from "@/lib/geo/visibility/keywords";
import { loadKeywords } from "@/lib/geo/visibility/store";
import type { CheckFacts, VisKeyword, VisPlatform, VisSet } from "@/lib/geo/visibility/types";
import { isPlatform } from "@/lib/geo/visibility/types";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { getKbStats } from "@/lib/kb/store";
import { buildRows, poolOfAnswer, poolOfFacts, type CheckInput } from "./rows";
import { groundedText } from "./sentences";
import { platformOfEngine } from "./state";
import type { GroundedAnswer, GroundingDetail, GroundingRow, KbPassage } from "./types";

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

interface Loaded {
  version: string;
  checks: CheckInput[];
  keywords: Map<string, VisKeyword>;
}

type G = typeof globalThis & { __rnGroundingChecks?: Map<string, Loaded> };
const cache = (): Map<string, Loaded> => ((globalThis as G).__rnGroundingChecks ??= new Map());

/** The set's stored checks, newest done one per keyword × platform (cached until another answer arrives). */
export async function loadChecks(set: Pick<VisSet, "id">): Promise<Loaded> {
  const client = await pg();
  if (!client) throw new Error("db_unavailable");
  const head = await client.query<{ n: number; last: unknown; kw: number }>(
    `SELECT (SELECT count(*) FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id WHERE r.set_id=$1 AND c.status='done')::int AS n,
            (SELECT max(c.done_at) FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id WHERE r.set_id=$1 AND c.status='done') AS last,
            (SELECT count(*) FROM aivis_keywords WHERE set_id=$1)::int AS kw`,
    [set.id],
  );
  const version = `${head.rows[0]?.n ?? 0}:${iso(head.rows[0]?.last) ?? ""}:${head.rows[0]?.kw ?? 0}`;
  const hit = cache().get(set.id);
  if (hit && hit.version === version) return hit;
  const [{ rows }, keywordList] = await Promise.all([
    client.query<{ platform: string; key: string; facts: unknown; done_at: unknown }>(
      `SELECT DISTINCT ON (c.platform, c.key) c.platform, c.key, c.facts, c.done_at
         FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id
        WHERE r.set_id=$1 AND c.status='done' AND c.facts IS NOT NULL
        ORDER BY c.platform, c.key, c.done_at DESC NULLS LAST, r.created_at DESC`,
      [set.id],
    ),
    loadKeywords(set.id),
  ]);
  const checks: CheckInput[] = [];
  for (const r of rows) {
    if (!isPlatform(r.platform)) continue;
    const facts = json<CheckFacts | null>(r.facts, null);
    if (!facts) continue;
    checks.push({ platform: r.platform, key: String(r.key), facts, at: iso(r.done_at) });
  }
  const loaded: Loaded = { version, checks, keywords: new Map(keywordList.map((k) => [k.key, k] as const)) };
  cache().set(set.id, loaded);
  if (cache().size > 6) cache().delete(cache().keys().next().value as string);
  return loaded;
}

const answersOf = (scope: string, keyword?: string): Promise<FanoutAnswer[]> => listFanoutAnswers(scope, keyword).catch(() => []);

export interface GroundingData {
  rows: GroundingRow[];
  checks: CheckInput[];
  keywords: Map<string, VisKeyword>;
  answers: FanoutAnswer[];
}

/** Every grounding row of the property: its own set's checks plus the on-demand answers of its Brain. */
export async function groundingData(input: { scope: string; target: string; set: VisSet | null }): Promise<GroundingData> {
  const [loaded, answers] = await Promise.all([input.set ? loadChecks(input.set) : Promise.resolve(null), answersOf(input.scope)]);
  const checks = loaded?.checks ?? [];
  const keywords = loaded?.keywords ?? new Map<string, VisKeyword>();
  return { rows: buildRows({ checks, answers, keywords, target: input.target }), checks, keywords, answers };
}

/**
 * The user's best matching page per keyword when no page of theirs was read: their page another
 * platform cites for it, else the page that ranks for it (AI Overviews check), else Labs' URL —
 * the same order as AI Visibility's gap list.
 */
export function bestPagesOf(checks: CheckInput[], keywords: Map<string, VisKeyword>): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of checks) if (c.facts.y?.[0] && !out.has(c.key)) out.set(c.key, c.facts.y[0]);
  for (const c of checks) if (c.facts.g?.y?.[0] && !out.has(c.key)) out.set(c.key, c.facts.g.y[0]);
  for (const c of checks) if (!out.has(c.key) && c.facts.ru) out.set(c.key, c.facts.ru);
  for (const [key, k] of keywords) if (!out.has(key) && k.url) out.set(key, k.url);
  return out;
}

const PASSAGE_MAX = 700;

/** The user's best passages for a keyword in their Knowledge Base; null when it has no pages. */
export async function kbPassages(property: string | null, keyword: string, k = 3): Promise<KbPassage[] | null> {
  if (!property) return null;
  const stats = await getKbStats(property).catch(() => ({ pages: 0 }));
  if (!stats.pages) return null;
  const hits = await searchKnowledgeBase(property, keyword, { k, queryVector: null }).catch(() => []);
  return hits.map((h) => ({ url: h.url, headingPath: h.headingPath, text: h.content.length > PASSAGE_MAX ? `${h.content.slice(0, PASSAGE_MAX)}…` : h.content, score: Math.round(h.score * 1000) / 1000 }));
}

const ANSWERS_SHOWN = 3;

export function groundedAnswer(a: FanoutAnswer, target: string): GroundedAnswer {
  const g = groundedText(a.text ?? "", a.citations ?? [], target);
  return { id: a.id, engine: a.engine, model: a.model, createdAt: a.createdAt, ...g, clipped: (a.text ?? "").length >= 8000, fanOut: a.fanOut ?? [] };
}

/** One row's drawer: pool vs cited, the excerpt, the full on-demand answers, your best passage. */
export async function groundingDetail(input: { scope: string; target: string; property: string | null; set: VisSet | null; id: string }): Promise<GroundingDetail | null> {
  const [platform, ...rest] = input.id.split(":");
  const key = rest.join(":");
  if (!isPlatform(platform) || !key) return null;
  const data = await groundingData(input);
  const row = data.rows.find((r) => r.id === input.id);
  if (!row) return null;
  const check = data.checks.find((c) => c.platform === platform && c.key === key) ?? null;
  const answers = data.answers.filter((a) => platformOfEngine(a.engine) === (platform as VisPlatform) && !a.predicted && keyOf(a.keyword) === key);
  const latestAnswer = answers.find((a) => a.id === row.answerId) ?? answers[0] ?? null;
  const fromAnswer = row.source === "answer" && latestAnswer;
  const { pool, poolKnown } = fromAnswer ? poolOfAnswer(latestAnswer, input.target) : check ? poolOfFacts(check.facts, input.target) : { pool: [], poolKnown: false };
  const excerpt = fromAnswer ? clipText(latestAnswer.text, 240) : (check?.facts.x ?? "");
  const fanOut = (fromAnswer ? latestAnswer.fanOut : check?.facts.f) ?? [];
  return {
    row,
    pool,
    poolKnown,
    excerpt,
    fanOut,
    answers: answers.slice(0, ANSWERS_SHOWN).map((a) => groundedAnswer(a, input.target)),
    passages: await kbPassages(input.property, row.keyword),
    topCompetitor: row.citedInstead[0] ?? null,
  };
}


const clipText = (s: string, max: number): string => {
  const one = String(s ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max).replace(/[\ud800-\udbff]$/, "")}…` : one;
};
