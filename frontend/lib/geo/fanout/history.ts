/**
 * A keyword's saved lookups, in plain terms: which stored answers make one run (one request, several
 * engines), what changed between two runs of an engine, and the History tab's rows. Pure and
 * client-safe; the database half is ./runs.ts.
 *
 * A run is what a user asked for once. Answers carry its `runId`; older ones have
 * none and are grouped by keyword within the same minute, which is how they were made. Nothing here
 * compares a predicted list with a real one: a change is only ever worked out within one engine, and
 * predicted Google is an engine of its own.
 */

import { ENGINES, terms, type BrandState } from "./model";
import type { FanoutEngine } from "./types";

export interface Market {
  locationName: string;
  languageCode: string;
}

/** A stored answer without its text: what lists and comparisons read. */
export interface AnswerSummary {
  id: string;
  runId: string | null;
  engine: FanoutEngine;
  keyword: string;
  kwKey: string;
  createdAt: string;
  fanOut: string[];
  searches: number;
  brand: { cited: boolean; mentioned: boolean; position: number | null };
  /** It has an answer to judge: a text or citations (a predicted list has neither). */
  answered: boolean;
  cost: number;
  predicted: boolean;
  market: Market | null;
  model: string | null;
}

/** What a run remembers beyond its answers. Older runs have none. */
export interface RunRecord {
  id: string;
  kwKey: string;
  keyword: string;
  market: Market | null;
  engines: FanoutEngine[];
  failed: { engine: FanoutEngine; message: string }[];
  /** How many answers came back: more than survive means the limit has trimmed this run. */
  answered: number;
  cost: number;
  createdAt: string;
}

export interface RunEngine {
  engine: FanoutEngine;
  answerId: string | null;
  predicted: boolean;
  searches: number;
  fanOut: string[];
  brand: BrandState;
  position: number | null;
  cost: number;
  model: string | null;
  /** In plain words, when this engine failed in this run. */
  failed: string | null;
}

export interface BrandCounts {
  cited: number;
  named: number;
  absent: number;
  answers: number;
}

export interface LookupRun {
  id: string;
  keyword: string;
  kwKey: string;
  at: string;
  market: Market | null;
  engines: RunEngine[];
  searches: number;
  /** The best the real engines gave; "none" when nothing was there to judge (only a predicted list). */
  brand: BrandState;
  /** The answers behind that, as the "Your brand" column counts them: "Cited in 1 of 3 answers". */
  brandCounts: BrandCounts;
  cost: number;
  /** An older run: grouped by keyword within the minute. */
  old: boolean;
  /** The limit on saved answers has removed part of this run. */
  trimmed: boolean;
}

const BRAND_RANK: Record<BrandState, number> = { cited: 3, named: 2, absent: 1, none: 0 };

export const betterBrand = (a: BrandState, b: BrandState): BrandState => (BRAND_RANK[b] > BRAND_RANK[a] ? b : a);

const brandOf = (a: Pick<AnswerSummary, "predicted" | "answered" | "brand">): BrandState => {
  if (a.predicted || !a.answered) return "none";
  if (a.brand.cited) return "cited";
  if (a.brand.mentioned) return "named";
  return "absent";
};

/** The run an answer belongs to: its own id, or for an older answer its keyword and minute. */
export const runKeyOf = (a: Pick<AnswerSummary, "runId" | "kwKey" | "createdAt">): string => a.runId || `old:${a.createdAt.slice(0, 16)}:${a.kwKey}`;

const byEngine = (a: RunEngine, b: RunEngine) => ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine);

/**
 * Stored answers (and run records) as runs, newest first. A run whose answers the limit has all removed
 * is not listed, unless it never had any: every engine failing is a lookup that happened.
 */
export function groupRuns(answers: AnswerSummary[], records: RunRecord[] = []): LookupRun[] {
  const runs = new Map<string, LookupRun>();
  for (const a of answers) {
    const key = runKeyOf(a);
    let run = runs.get(key);
    if (!run) {
      run = { id: key, keyword: a.keyword, kwKey: a.kwKey, at: a.createdAt, market: a.market, engines: [], searches: 0, brand: "none", brandCounts: { cited: 0, named: 0, absent: 0, answers: 0 }, cost: 0, old: !a.runId, trimmed: false };
      runs.set(key, run);
    }
    if (a.createdAt < run.at) run.at = a.createdAt;
    if (!run.market && a.market) run.market = a.market;
    const brand = brandOf(a);
    run.engines.push({ engine: a.engine, answerId: a.id, predicted: a.predicted, searches: a.searches, fanOut: a.fanOut, brand, position: a.brand.position, cost: a.cost, model: a.model, failed: null });
    run.searches += a.searches;
    run.brand = betterBrand(run.brand, brand);
    if (brand !== "none") {
      run.brandCounts.answers++;
      if (brand === "cited") run.brandCounts.cited++;
      else if (brand === "named") run.brandCounts.named++;
      else run.brandCounts.absent++;
    }
    run.cost += a.cost;
  }
  for (const r of records) {
    let run = runs.get(r.id);
    if (!run) {
      if (r.answered > 0) continue;
      run = { id: r.id, keyword: r.keyword, kwKey: r.kwKey, at: r.createdAt, market: r.market, engines: [], searches: 0, brand: "none", brandCounts: { cited: 0, named: 0, absent: 0, answers: 0 }, cost: 0, old: false, trimmed: false };
      runs.set(r.id, run);
    }
    run.market = r.market ?? run.market;
    run.trimmed = r.answered > run.engines.length;
    for (const f of r.failed) {
      run.engines.push({ engine: f.engine, answerId: null, predicted: f.engine === "google_predicted", searches: 0, fanOut: [], brand: "none", position: null, cost: 0, model: null, failed: f.message });
    }
  }
  const out = [...runs.values()];
  for (const run of out) {
    run.engines.sort(byEngine);
    run.cost = Math.round(run.cost * 1e6) / 1e6;
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

/* ───────────────────────────── what changed since the previous run ───────────────────────────── */

export interface EngineChange {
  engine: FanoutEngine;
  predicted: boolean;
  /**
   * compared: both runs listed searches · first: no earlier run of this engine · no_searches: one of the
   * two listed none, so the searches cannot be compared · not_asked: the previous run asked it, this one
   * did not · failed: it failed in this run.
   */
  status: "compared" | "first" | "no_searches" | "not_asked" | "failed";
  /** The run this one is compared with: the newest earlier run with an answer from this engine. */
  previous: { id: string; at: string } | null;
  added: string[];
  gone: string[];
  /** Nearly the same search, worded differently: not a new topic. */
  reworded: { from: string; to: string }[];
  same: number;
  brandBefore: BrandState | null;
  brandAfter: BrandState | null;
  brandChanged: boolean;
}

const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** At least half their words in common (ChatGPT's long search often comes back reworded). */
const REWORDED_AT = 0.5;
/**
 * Only long searches can be "the same one, reworded". "free seo tools" and "seo tools pricing" share most
 * of their few words and are different questions.
 */
const REWORDED_MIN_TERMS = 6;

function overlap(a: string, b: string): number {
  const x = new Set(terms(a));
  const y = new Set(terms(b));
  if (x.size < REWORDED_MIN_TERMS || y.size < REWORDED_MIN_TERMS) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

/** The searches of two answers of one engine: new, gone, the same, and the ones merely reworded. */
export function diffSearches(before: string[], after: string[]): Pick<EngineChange, "added" | "gone" | "reworded" | "same"> {
  const was = new Map(before.map((q) => [fold(q), q] as const));
  const now = new Map(after.map((q) => [fold(q), q] as const));
  let same = 0;
  for (const k of now.keys()) if (was.has(k)) same++;
  let added = [...now].filter(([k]) => !was.has(k)).map(([, q]) => q);
  const gone = [...was].filter(([k]) => !now.has(k)).map(([, q]) => q);
  const reworded: { from: string; to: string }[] = [];
  const left = [...gone];
  added = added.filter((q) => {
    let best = -1;
    let score = 0;
    left.forEach((g, i) => {
      const s = overlap(g, q);
      if (s > score) {
        score = s;
        best = i;
      }
    });
    if (best < 0 || score < REWORDED_AT) return true;
    reworded.push({ from: left[best], to: q });
    left.splice(best, 1);
    return false;
  });
  return { added, gone: left, reworded, same };
}

/**
 * What changed in `runId` since before, per engine. Each engine is held against the newest earlier run
 * with an answer from THAT engine, never another's: predicted Google is its own engine, so a predicted
 * list is only ever compared with an earlier predicted list, and its brand state is never read (it has
 * no answer to read it from).
 */
export function changesSince(runs: LookupRun[], runId: string): EngineChange[] {
  const at = runs.findIndex((r) => r.id === runId);
  if (at < 0) return [];
  const older = runs.slice(at + 1);
  const run = runs[at];
  const out: EngineChange[] = [];
  const blank = { added: [] as string[], gone: [] as string[], reworded: [] as { from: string; to: string }[], same: 0 };
  for (const e of run.engines) {
    if (e.failed) {
      out.push({ engine: e.engine, predicted: e.predicted, status: "failed", previous: null, ...blank, brandBefore: null, brandAfter: null, brandChanged: false });
      continue;
    }
    let prevRun: LookupRun | undefined;
    let prev: RunEngine | undefined;
    for (const r of older) {
      prev = r.engines.find((x) => x.engine === e.engine && !x.failed && x.predicted === e.predicted);
      if (prev) {
        prevRun = r;
        break;
      }
    }
    if (!prev || !prevRun) {
      out.push({ engine: e.engine, predicted: e.predicted, status: "first", previous: null, ...blank, brandBefore: null, brandAfter: e.predicted ? null : e.brand, brandChanged: false });
      continue;
    }
    const brandBefore = e.predicted ? null : prev.brand;
    const brandAfter = e.predicted ? null : e.brand;
    const brandChanged = !e.predicted && prev.brand !== "none" && e.brand !== "none" && prev.brand !== e.brand;
    const previous = { id: prevRun.id, at: prevRun.at };
    if (!prev.searches || !e.searches) {
      out.push({ engine: e.engine, predicted: e.predicted, status: "no_searches", previous, ...blank, brandBefore, brandAfter, brandChanged });
      continue;
    }
    out.push({ engine: e.engine, predicted: e.predicted, status: "compared", previous, ...diffSearches(prev.fanOut, e.fanOut), brandBefore, brandAfter, brandChanged });
  }
  // Asked last time, not this time: said, so its absence does not read as "nothing changed".
  const before = older[0];
  if (before) {
    for (const e of before.engines) {
      if (run.engines.some((x) => x.engine === e.engine)) continue;
      out.push({ engine: e.engine, predicted: e.predicted, status: "not_asked", previous: { id: before.id, at: before.at }, ...blank, brandBefore: null, brandAfter: null, brandChanged: false });
    }
  }
  return out.sort((a, b) => ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine));
}

/* ───────────────────────────── the History tab ───────────────────────────── */

export interface CheckKeywordRow {
  kwKey: string;
  keyword: string;
  searches: number;
  engines: FanoutEngine[];
  lastSeen: string;
  brand: BrandState;
}

/** One row of the History tab: a lookup, or (when asked for) a keyword AI Visibility checked. */
export interface HistoryRow {
  kind: "lookup" | "check";
  id: string;
  keyword: string;
  at: string;
  market: Market | null;
  engines: { engine: FanoutEngine; searches: number | null; failed: boolean; predicted: boolean }[];
  searches: number;
  brand: BrandState;
  /** A lookup's answers by brand state; null for a check row, which keeps a state but no answers to count. */
  brandCounts: BrandCounts | null;
  /** What DataForSEO reported; null for a check row (it is on AI Visibility's run). */
  cost: number | null;
  old: boolean;
  trimmed: boolean;
}

export const historyRowOfRun = (r: LookupRun): HistoryRow => ({
  kind: "lookup",
  id: r.id,
  keyword: r.keyword,
  at: r.at,
  market: r.market,
  engines: r.engines.map((e) => ({ engine: e.engine, searches: e.searches, failed: !!e.failed, predicted: e.predicted })),
  searches: r.searches,
  brand: r.brand,
  brandCounts: r.brandCounts,
  cost: r.cost,
  old: r.old,
  trimmed: r.trimmed,
});

export const historyRowOfCheck = (c: CheckKeywordRow): HistoryRow => ({
  kind: "check",
  id: `check:${c.kwKey}`,
  keyword: c.keyword,
  at: c.lastSeen,
  market: null,
  engines: [...c.engines].sort((a, b) => ENGINES.indexOf(a) - ENGINES.indexOf(b)).map((engine) => ({ engine, searches: null, failed: false, predicted: engine === "google_predicted" })),
  searches: c.searches,
  brand: c.brand,
  brandCounts: null,
  cost: null,
  old: false,
  trimmed: false,
});

export interface HistoryQuery {
  search?: string;
  engine?: FanoutEngine | "";
  sort?: string | null;
  dir?: string | null;
  page?: number;
  size?: number;
}

export const HISTORY_SORTS = ["when", "keyword", "searches", "brand", "cost"] as const;

/** Filter, search, sort and one page of the rows. Newest first until a header is clicked. */
export function queryHistory(rows: HistoryRow[], q: HistoryQuery): { rows: HistoryRow[]; total: number; page: number; pages: number } {
  const search = fold(String(q.search ?? ""));
  let kept = rows;
  if (q.engine) kept = kept.filter((r) => r.engines.some((e) => e.engine === q.engine));
  if (search) kept = kept.filter((r) => fold(r.keyword).includes(search));
  const sort = (HISTORY_SORTS as readonly string[]).includes(String(q.sort)) ? String(q.sort) : "when";
  const sign = q.dir === "asc" ? 1 : -1;
  const value = (r: HistoryRow): number | string | null =>
    sort === "keyword" ? fold(r.keyword) : sort === "searches" ? r.searches : sort === "brand" ? BRAND_RANK[r.brand] : sort === "cost" ? r.cost : r.at;
  const sorted = [...kept].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    // A row with no value (a check row has no cost of its own) sinks either way.
    if (x == null && y == null) return b.at.localeCompare(a.at);
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === "string" || typeof y === "string") return sign * String(x).localeCompare(String(y)) || b.at.localeCompare(a.at);
    return sign * (x - y) || b.at.localeCompare(a.at);
  });
  const size = Math.min(200, Math.max(10, Math.floor(q.size ?? 50)));
  const total = sorted.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), pages);
  return { rows: sorted.slice((page - 1) * size, page * size), total, page, pages };
}

/* ───────────────────────────── reading an answer ───────────────────────────── */

/** An answer's markdown as plain reading text: images and link targets out, emphasis unwrapped, lines kept. Rendered as text. */
export function answerPlain(markdown: string): string {
  return String(markdown ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[(\d+)\]\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/`+/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
