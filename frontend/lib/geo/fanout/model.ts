/**
 * Query Fan-Out's own vocabulary (the Queries and Opportunities pages): one row per fan-out query,
 * the brand state of the answers that produced it, Knowledge Base coverage, and the AI's grouped
 * opportunities. Pure and client-safe: the pages paint from these, the server modules beside this
 * file fill them, and the tests run without a database.
 *
 * The shared contract with the Grounding page (FanoutAnswer, FanoutEngine) is ./types.ts.
 */

import type { FanoutEngine } from "./types";

export const ENGINES: readonly FanoutEngine[] = ["chatgpt", "gemini", "claude", "perplexity", "google_predicted"];

export const ENGINE_LABEL: Record<FanoutEngine, string> = {
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  claude: "Claude",
  perplexity: "Perplexity",
  google_predicted: "Google (predicted)",
};

/** The brand chip each engine shows (components/ui/BrandIcon names). */
export const ENGINE_ICON: Record<FanoutEngine, string> = {
  chatgpt: "chatgpt",
  gemini: "gemini",
  claude: "claude",
  perplexity: "perplexity",
  google_predicted: "googleai",
};

/** What Get fan-out ticks by default. Not Perplexity: real Sonar reported no searches on 2026-10-30. */
export const DEFAULT_FANOUT_ENGINES: readonly FanoutEngine[] = ["chatgpt", "google_predicted"];

/** Said before a run that includes Perplexity (real Sonar, 2026-10-30: fan_out_queries null). */
export const PERPLEXITY_MAY_NOT_REPORT = "Perplexity may not report its searches, though it still gives an answer and citations.";

/** Said after an answer with no searches: never a blank. */
export const noSearchesText = (engine: string): string => (engine === "perplexity" ? "Perplexity didn't report its searches" : "This answer listed no searches");

export const isEngine = (v: unknown): v is FanoutEngine => typeof v === "string" && (ENGINES as readonly string[]).includes(v);

/**
 * The brand in the answer a fan-out query came from: cited (your page is a source) · named (in the
 * text, not linked) · absent (an answer without you) · none (no answer to judge: a predicted list).
 */
export type BrandState = "cited" | "named" | "absent" | "none";

export const BRAND_STATES: readonly BrandState[] = ["cited", "named", "absent", "none"];

export const isBrandState = (v: unknown): v is BrandState => typeof v === "string" && (BRAND_STATES as readonly string[]).includes(v);

/** CheckFacts' a / c / m as a brand state (cited wins over named). */
export function brandOfFacts(facts: { a: boolean; c: boolean; m: boolean }): BrandState {
  if (!facts.a) return "none";
  if (facts.c) return "cited";
  if (facts.m) return "named";
  return "absent";
}

/** Fan-out predicted for Google is grouped by the kind of sub-query (the Qforia-style taxonomy). */
export const PREDICTED_KINDS = ["related", "implicit", "comparative", "entity", "reformulation", "recency"] as const;
export type PredictedKind = (typeof PREDICTED_KINDS)[number];

/** One stored row: a fan-out query, from one keyword, on one engine. */
export interface FanoutHit {
  qkey: string;
  query: string;
  engine: FanoutEngine;
  kwKey: string;
  keyword: string;
  brand: BrandState;
  kind: string | null;
  times: number;
  firstSeen: string;
  lastSeen: string;
}

/** The Knowledge Base's best passage for a query, rated by how many of its words the passage has. */
export type CoverageLevel = "covered" | "weak" | "none";

export const COVERAGE_LABEL: Record<CoverageLevel, string> = { covered: "Covered", weak: "Weak", none: "Not covered" };

export interface CoverageRow {
  key: string;
  query: string;
  level: CoverageLevel;
  url: string | null;
  heading: string | null;
  /** Share of the query's words found in the best passage (0–1), weighed as weighTerms says for a long query. */
  score: number;
  matched: number;
  terms: number;
  /** A short piece of the best passage (≤ 240 chars). */
  passage: string | null;
}

/** One row of the Queries table: a fan-out query with every keyword and engine that led to it. */
export interface FanoutQueryRow {
  key: string;
  query: string;
  engines: FanoutEngine[];
  /** Only Google's predicted list has it: no AI actually searched for it. */
  predictedOnly: boolean;
  /** Every (keyword, engine) that led here, newest first. */
  from: { keyword: string; engine: FanoutEngine; brand: BrandState; times: number; lastSeen: string; kind: string | null }[];
  keywordCount: number;
  /** How many answers listed it, across keywords, engines and re-checks. */
  times: number;
  brand: { cited: number; named: number; absent: number; answers: number };
  kinds: string[];
  firstSeen: string;
  lastSeen: string;
  /** Already a keyword of the property's AI Visibility set. */
  tracked: boolean;
  coverage: CoverageRow | null;
}

/** Fold the stored rows into one row per query. `tracked` holds folded keyword keys of the AI Visibility set. */
export function aggregate(hits: FanoutHit[], tracked: Set<string> = new Set(), coverage: Map<string, CoverageRow> = new Map()): FanoutQueryRow[] {
  const by = new Map<string, FanoutQueryRow & { kw: Set<string> }>();
  for (const h of hits) {
    let row = by.get(h.qkey);
    if (!row) {
      row = {
        key: h.qkey,
        query: h.query,
        engines: [],
        predictedOnly: true,
        from: [],
        keywordCount: 0,
        times: 0,
        brand: { cited: 0, named: 0, absent: 0, answers: 0 },
        kinds: [],
        firstSeen: h.firstSeen,
        lastSeen: h.lastSeen,
        tracked: tracked.has(h.qkey),
        coverage: coverage.get(h.qkey) ?? null,
        kw: new Set<string>(),
      };
      by.set(h.qkey, row);
    }
    if (!row.engines.includes(h.engine)) row.engines.push(h.engine);
    if (h.engine !== "google_predicted") row.predictedOnly = false;
    row.from.push({ keyword: h.keyword, engine: h.engine, brand: h.brand, times: h.times, lastSeen: h.lastSeen, kind: h.kind });
    row.kw.add(h.kwKey);
    row.times += Math.max(1, h.times);
    if (h.brand !== "none") {
      row.brand.answers++;
      if (h.brand === "cited") row.brand.cited++;
      else if (h.brand === "named") row.brand.named++;
      else row.brand.absent++;
    }
    if (h.kind && !row.kinds.includes(h.kind)) row.kinds.push(h.kind);
    if (h.firstSeen < row.firstSeen) row.firstSeen = h.firstSeen;
    if (h.lastSeen > row.lastSeen) row.lastSeen = h.lastSeen;
  }
  return [...by.values()]
    .map(({ kw, ...r }) => ({
      ...r,
      keywordCount: kw.size,
      engines: ENGINES.filter((e) => r.engines.includes(e)),
      from: [...r.from].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.keyword.localeCompare(b.keyword)),
    }))
    .sort((a, b) => b.keywordCount - a.keywordCount || b.times - a.times || a.query.localeCompare(b.query));
}

/** The query's own brand state, the best any answer gave: cited > named > absent > none. */
export function bestBrand(row: Pick<FanoutQueryRow, "brand">): BrandState {
  if (row.brand.cited) return "cited";
  if (row.brand.named) return "named";
  if (row.brand.answers) return "absent";
  return "none";
}

/** "Cited in 2 of 3 answers" · "Named in 1 of 2 answers" · "Not mentioned in any of 3 answers" · "No answer to check" (predicted). */
export function brandText(row: Pick<FanoutQueryRow, "brand">): string {
  const { cited, named, answers } = row.brand;
  if (!answers) return "No answer to check";
  const of = `of ${answers} answer${answers === 1 ? "" : "s"}`;
  if (cited) return `Cited in ${cited} ${of}${named ? ` · named in ${named}` : ""}`;
  if (named) return `Named in ${named} ${of}`;
  return `Not mentioned in ${answers === 1 ? "the answer" : `any of ${answers} answers`}`;
}

/** A number the "Your brand" column sorts by: cited share first, then named share, then answers. */
export function brandSortValue(row: Pick<FanoutQueryRow, "brand">): number {
  const { cited, named, answers } = row.brand;
  if (!answers) return -1;
  return (cited / answers) * 1000 + (named / answers) * 10 + Math.min(answers, 9) / 10;
}

export interface QueryFilter {
  engine?: FanoutEngine | "real" | "";
  brand?: BrandState | "";
  notTracked?: boolean;
  coverage?: CoverageLevel | "";
  search?: string;
}

/** The table's filters, in the order the bar shows them. */
export function filterRows(rows: FanoutQueryRow[], f: QueryFilter): FanoutQueryRow[] {
  const search = String(f.search ?? "").trim().toLowerCase();
  return rows.filter((r) => {
    if (f.engine === "real" && r.predictedOnly) return false;
    if (f.engine && f.engine !== "real" && !r.engines.includes(f.engine)) return false;
    if (f.brand && bestBrand(r) !== f.brand) return false;
    if (f.notTracked && r.tracked) return false;
    if (f.coverage && (r.coverage?.level ?? null) !== f.coverage) return false;
    if (search && !r.key.includes(search) && !r.from.some((x) => x.keyword.toLowerCase().includes(search))) return false;
    return true;
  });
}

/* ───────────────────────────── coverage (words, no AI) ───────────────────────────── */

/** Words that say nothing about the topic: a passage is not "covering" a query by having "how" and "the". */
const STOP = new Set(
  "a an and are as at be best by can do does for from get has have how i if in into is it its me my near of on or our should so than that the their them then there these this to vs versus was what when where which who why will with without you your 2024 2025 2026 2027".split(" "),
);

/** A crude English stem: enough that "tools" meets "tool" and "tracking" meets "track". */
export const stem = (w: string): string => w.replace(/(?:ies)$/, "y").replace(/(?:ing|ed|es|s)$/, "").slice(0, 12);

/** The distinctive words of a text, stemmed, once each. */
export function terms(text: string): string[] {
  const words = String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  const out: string[] = [];
  for (const w of words ?? []) {
    const clean = w.replace(/['’]s$/, "").replace(/['’-]/g, "");
    if (clean.length < 2 || STOP.has(clean)) continue;
    const s = stem(clean);
    if (s.length >= 2 && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * ChatGPT's fan-out is usually ONE long search, not several short ones. An example: "best SEO tools
 * for small businesses 2026 comparison pricing features" and then seven product names. Counted word by word, a page that plainly answers it but names no competitor holds 7 of
 * 16 words, and reads as barely covered for not listing other brands. So from LONG_QUERY_TERMS words:
 *  - a name the query lists, or a year, counts for NAME_WEIGHT against 1 for a word of its topic;
 *  - the score is out of LONG_QUERY_OUT_OF at most, for the long query that gives no names away (all lower
 *    case, or all Title Case).
 * A shorter query is untouched: every word counts 1, out of all of them.
 */
export const LONG_QUERY_TERMS = 9;
export const NAME_WEIGHT = 0.25;
export const LONG_QUERY_OUT_OF = 12;

export interface TermWeights {
  long: boolean;
  /** What one of the query's terms counts for. */
  weight: (term: string) => number;
  /** What the query's terms add up to at most. */
  outOf: number;
}

const isNameWord = (w: string): boolean => /^\p{Lu}\p{Ll}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w);
const isCaps = (w: string): boolean => /^\p{Lu}{2,}$/u.test(w);

/**
 * How much each of a query's terms counts. A name is a capitalised word past the first (the first is
 * capitalised anyway), or letters like "SE" beside one ("SE Ranking"); "SEO tools" stays a topic. Fewer than
 * three topic words left means the capitals say nothing (a query in Title Case), and every word counts 1.
 * `toTerms` is the caller's own word list (this page's terms(), Compare's termsOf()).
 */
export function weighTerms(query: string, want: string[], toTerms: (text: string) => string[]): TermWeights {
  if (want.length < LONG_QUERY_TERMS) return { long: false, weight: () => 1, outOf: want.length };
  const words = String(query ?? "").normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  const names = new Set<string>();
  const topic = new Set<string>();
  words.forEach((w, i) => {
    const name = /^(?:19|20)\d\d$/.test(w) || (i > 0 && (isNameWord(w) || (isCaps(w) && (isNameWord(words[i - 1]) || isNameWord(words[i + 1] ?? "")))));
    for (const t of toTerms(w)) (name ? names : topic).add(t);
  });
  const light = new Set(want.filter((t) => names.has(t) && !topic.has(t)));
  const full = want.length - light.size;
  if (full < 3) return { long: true, weight: () => 1, outOf: Math.min(LONG_QUERY_OUT_OF, want.length) };
  return { long: true, weight: (t) => (light.has(t) ? NAME_WEIGHT : 1), outOf: Math.min(LONG_QUERY_OUT_OF, full + light.size * NAME_WEIGHT) };
}

/** Share of the query's words in the passage (weighed, for a long query): 0.75+ covered, 0.4+ weak, else not covered. */
export const COVERED_AT = 0.75;
export const WEAK_AT = 0.4;

export function levelOf(score: number, hasHit: boolean): CoverageLevel {
  if (!hasHit) return "none";
  if (score >= COVERED_AT) return "covered";
  if (score >= WEAK_AT) return "weak";
  return "none";
}

/**
 * The query's coverage from the Knowledge Base's hits (keyword search): the hit holding the most of
 * the query's words (heading and text together) wins, the search's own rank breaking ties.
 */
export function coverageOf(key: string, query: string, hits: { url: string; headingPath: string; content: string }[]): CoverageRow {
  const want = terms(query);
  const weigh = weighTerms(query, want, terms);
  let best: { hit: (typeof hits)[number]; matched: number; worth: number } | null = null;
  for (const hit of hits) {
    const have = new Set(terms(`${hit.headingPath} ${hit.content}`));
    const held = want.filter((t) => have.has(t) || [...have].some((h) => h.length >= 4 && t.length >= 4 && (h.startsWith(t) || t.startsWith(h))));
    const worth = held.reduce((n, t) => n + weigh.weight(t), 0);
    if (!best || worth > best.worth) best = { hit, matched: held.length, worth };
  }
  const score = want.length && best ? Math.min(1, best.worth / weigh.outOf) : 0;
  const level = levelOf(score, !!best && best.matched > 0);
  const passage = best && best.matched > 0 ? best.hit.content.replace(/\s+/g, " ").trim().slice(0, 240) : null;
  return {
    key,
    query,
    level,
    url: best && best.matched > 0 ? best.hit.url : null,
    heading: best && best.matched > 0 ? best.hit.headingPath || null : null,
    score: Math.round(score * 100) / 100,
    matched: best?.matched ?? 0,
    terms: want.length,
    passage,
  };
}

export interface CoverageAnalysis {
  id: string;
  createdAt: string;
  /** The Knowledge Base the queries were searched in (a Search Console property). */
  property: string;
  kbPages: number;
  rows: CoverageRow[];
  counts: Record<CoverageLevel, number>;
  /** Queries left out because there were more than the search takes in one go. */
  skipped: number;
}

/* ───────────────────────────── opportunities (the AI step) ───────────────────────────── */

export type OpportunityType = "article" | "section";
export type Priority = "high" | "medium" | "low";

export interface Opportunity {
  id: string;
  title: string;
  type: OpportunityType;
  /** For a new section: the existing page of the user's site it goes on. */
  url: string | null;
  /** The fan-out queries it answers (their text). */
  queries: string[];
  why: string;
  priority: Priority;
}

export interface OpportunityAnalysis {
  id: string;
  createdAt: string;
  /** The coverage analysis it was built from. */
  coverageId: string;
  /** "OpenAI · gpt-4o-mini", "Claude plan". */
  model: string;
  calls: number;
  /** Weak and uncovered queries the AI read. */
  queries: number;
  /** Weak and uncovered queries left out (the most-searched went first). */
  skipped: number;
  opportunities: Opportunity[];
  /** It stopped part-way, and somebody kept what it had: the queries the AI never got to, and whether its lists were merged. */
  missing?: { queries: number; merged: boolean };
}

export const PRIORITY_RANK: Record<Priority, number> = { high: 3, medium: 2, low: 1 };
