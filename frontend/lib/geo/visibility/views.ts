/**
 * The report's read side for the pages, exports and AI chat: one run's rows, gaps, pages, ideas and
 * competitors, worked out from the stored facts and kept in memory per run and per number of
 * checks back — so paging and sorting a 50,000-keyword table re-reads nothing until another answer
 * arrives. Server-only.
 *
 * "One run" is either a real run or the whole set (./setview: the latest result of every keyword ×
 * platform across the set's runs — the default since runs check the next batch of keywords).
 */

import { buildSummary } from "./runner";
import {
  citedPages,
  fanOutIdeas,
  gapRows,
  keywordRows,
  rankButUncited,
  sortKeywordRows,
  trendOf,
  type KeywordSortCol,
} from "./report";
import { isSetView, loadSetChecks, setTrend, type SetCoverage } from "./setview";
import { summarize, type FactRow } from "./report";
import * as store from "./store";
import type { CitedPageRow, GapRow, IdeaRow, KeywordRow, RunSummary, TrendPoint, VisKeyword, VisRun } from "./types";
import { isPlatform } from "./types";

interface Built {
  version: string;
  rows: KeywordRow[];
  gaps: GapRow[];
  pages: CitedPageRow[];
  ideas: IdeaRow[];
  summary: RunSummary;
  keywords: Map<string, VisKeyword>;
  /** The answered checks' facts (the gap list's best pages read them again). */
  facts: FactRow[];
  /** The whole-set view only: what it covers. */
  coverage?: SetCoverage;
}

type G = typeof globalThis & { __rnAivisViews?: Map<string, Built> };
const cache = (): Map<string, Built> => ((globalThis as G).__rnAivisViews ??= new Map());

/** Everything the report shows for one run, built once per (run, checks back). */
export async function built(run: VisRun): Promise<Built> {
  const version = `${run.done}:${run.status}:${run.updatedAt}`;
  const hit = cache().get(run.id);
  if (hit && hit.version === version) return hit;
  const whole = isSetView(run) ? await loadSetChecks(run.setId) : null;
  const [keywordList, checks, facts] = whole
    ? [await store.loadKeywords(run.setId), whole.checks, whole.facts]
    : await Promise.all([store.loadKeywords(run.setId), store.compactChecks(run.id), store.factsOfRun(run.id)]);
  const keywords = new Map(keywordList.map((k) => [k.key, k] as const));
  const organic = new Map<string, number | null>();
  for (const f of facts) if (f.platform === "ai_overview") organic.set(f.key, f.facts.r ?? null);
  let summary: RunSummary;
  if (whole) {
    summary = summarize({ runId: run.id, at: whole.coverage.latestAt ?? run.createdAt, target: run.target, platforms: run.platforms, keywordCount: whole.coverage.keywords, facts, statuses: checks });
  } else {
    const row = await store.getRunRow(run.id);
    summary = row?.summary && (run.status === "done" || run.status === "stopped") ? row.summary : await buildSummary(run);
  }
  const out: Built = {
    version,
    rows: keywordRows({ keywords: keywordList, checks, organic }),
    gaps: gapRows(facts, keywords, run.target),
    pages: citedPages(facts, keywords),
    ideas: fanOutIdeas(facts, keywords),
    summary,
    keywords,
    facts,
    ...(whole ? { coverage: whole.coverage } : {}),
  };
  cache().set(run.id, out);
  // A handful of runs at most: the newest one per set is what pages read.
  if (cache().size > 6) cache().delete(cache().keys().next().value as string);
  return out;
}

export const SORT_COLS: readonly KeywordSortCol[] = ["keyword", "impressions", "clicks", "position", "volume", "citedOn", "ai_mode", "ai_overview", "chatgpt", "gemini", "claude", "perplexity"];

export interface RowQuery {
  sort?: string;
  dir?: string;
  search?: string;
  /** "all" · "cited" (somewhere) · "uncited" · "rank_uncited" (top-10 position, cited nowhere) · "branded" · "unbranded". */
  show?: string;
}

/** The keyword × platform rows after the table's own search, "show" filter and sort. */
export function queryRows(b: Built, q: RowQuery): KeywordRow[] {
  const search = String(q.search ?? "").trim().toLowerCase();
  let rows = b.rows;
  if (search) rows = rows.filter((r) => r.key.includes(search));
  switch (q.show) {
    case "cited":
      rows = rows.filter((r) => r.citedOn > 0);
      break;
    case "uncited":
      rows = rows.filter((r) => r.citedOn === 0);
      break;
    case "rank_uncited":
      rows = rows.filter(rankButUncited);
      break;
    case "branded":
      rows = rows.filter((r) => r.branded);
      break;
    case "unbranded":
      rows = rows.filter((r) => !r.branded);
      break;
  }
  const col = (SORT_COLS as readonly string[]).includes(String(q.sort)) ? (q.sort as KeywordSortCol) : "impressions";
  const dir = q.dir === "asc" ? "asc" : "desc";
  return sortKeywordRows(rows, col, dir);
}

/** Gap rows, optionally one platform and a search, impressions first (or keyword A–Z). */
export function queryGaps(b: Built, q: { platform?: string; search?: string; sort?: string; dir?: string }): GapRow[] {
  const search = String(q.search ?? "").trim().toLowerCase();
  let rows = b.gaps;
  if (q.platform && isPlatform(q.platform)) rows = rows.filter((g) => g.platform === q.platform);
  if (search) rows = rows.filter((g) => g.key.includes(search) || g.competitors.some((c) => c.d.includes(search)));
  const sign = q.dir === "asc" ? 1 : -1;
  if (q.sort === "keyword") return [...rows].sort((a, b2) => sign * a.keyword.localeCompare(b2.keyword));
  if (q.sort === "position") return [...rows].sort((a, b2) => sign * ((a.position ?? 999) - (b2.position ?? 999)));
  if (q.sort === "competitors") return [...rows].sort((a, b2) => sign * (a.competitors.length - b2.competitors.length));
  return q.dir === "asc" ? [...rows].reverse() : rows;
}

/**
 * The user's best matching page for a gap keyword: their page another platform cites for it,
 * else the page that ranks organically for it (AI Overviews check), else Labs' ranking URL.
 */
export async function bestPages(_run: VisRun, b: Built): Promise<Map<string, string>> {
  const facts = b.facts;
  const out = new Map<string, string>();
  for (const f of facts) if (f.facts.y[0] && !out.has(f.key)) out.set(f.key, f.facts.y[0]);
  for (const f of facts) if (!out.has(f.key) && f.facts.ru) out.set(f.key, f.facts.ru);
  for (const [key, k] of b.keywords) if (!out.has(key) && k.url) out.set(key, k.url);
  return out;
}

/** The set's trend: one point per finished run, the whole set as it stood after that run. */
export async function trendFor(setId: string): Promise<TrendPoint[]> {
  const runs = await store.listRuns(setId, 60);
  return setTrend(trendOf(runs), runs);
}
