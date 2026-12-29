/**
 * The Queries table's read side, done on the server: a Brain's fan-out rows folded once into one row
 * per query and kept in memory until the table changes (store hitsVersion), then filtered, searched,
 * sorted and paged per request — so the page receives 50 rows, not tens of thousands (at 70,000 queries
 * that would be 31 MB and two seconds of sorting in the browser). Server-only.
 *
 * "Tracked" and Knowledge Base coverage change without the fan-out changing, so they are looked up per
 * request, never baked into the cache.
 */

import { aggregate, bestBrand, brandSortValue, COVERAGE_LABEL, ENGINE_LABEL, brandText, isBrandState, isEngine, type CoverageRow, type FanoutQueryRow, type QueryFilter } from "./model";
import { ROWS_KEPT, enforceBound, hitsVersion, listHits } from "./store";

interface Built {
  version: string;
  rows: FanoutQueryRow[];
  /** Folded keyword spellings per query key: every one of them is searchable, not only the first 20 shown. */
  keywords: Map<string, string>;
  totals: { queries: number; keywords: number; cited: number; named: number; absent: number; predicted: number };
}

type G = typeof globalThis & { __rnFanoutTables?: Map<string, Built> };
const cache = (): Map<string, Built> => ((globalThis as G).__rnFanoutTables ??= new Map());

/** The Brain's table, folded once per change of its rows. */
export async function tableFor(scope: string): Promise<Built> {
  let version = await hitsVersion(scope);
  // Rows written before the bound existed (or by anything that did not go through recordHits) are
  // brought within it before reading: the table never reads more than it keeps.
  for (let i = 0; Number(version.split(":")[0]) > ROWS_KEPT && i < 100; i++) {
    if (!(await enforceBound(scope))) break;
    version = await hitsVersion(scope);
  }
  const hit = cache().get(scope);
  if (hit && hit.version === version) return hit;
  const rows = aggregate(await listHits(scope));
  const keywords = new Map<string, string>();
  const allKeywords = new Set<string>();
  const totals = { queries: rows.length, keywords: 0, cited: 0, named: 0, absent: 0, predicted: 0 };
  for (const r of rows) {
    const kws = [...new Set(r.from.map((f) => f.keyword.toLowerCase()))];
    for (const k of kws) allKeywords.add(k);
    keywords.set(r.key, kws.join("\n"));
    const b = bestBrand(r);
    if (b === "cited") totals.cited++;
    else if (b === "named") totals.named++;
    else if (b === "absent") totals.absent++;
    if (r.predictedOnly) totals.predicted++;
  }
  totals.keywords = allKeywords.size;
  const built: Built = { version, rows, keywords, totals };
  cache().set(scope, built);
  // A handful of Brains at most: the one on screen is what is read.
  if (cache().size > 4) cache().delete(cache().keys().next().value as string);
  return built;
}

export const SORT_COLS = ["query", "engines", "keywords", "brand", "tracked", "coverage", "seen"] as const;
export type SortCol = (typeof SORT_COLS)[number];
export const PAGE_MAX = 2000;

export interface TableQuery extends QueryFilter {
  sort?: string | null;
  dir?: string | null;
  page?: number;
  size?: number;
}

/** The query string's table options, validated (anything else is ignored). */
export function tableQueryOf(p: URLSearchParams): TableQuery {
  const engine = p.get("engine") ?? "";
  const brand = p.get("brand") ?? "";
  const coverage = p.get("coverage") ?? "";
  return {
    engine: engine === "real" || isEngine(engine) ? (engine as QueryFilter["engine"]) : "",
    brand: isBrandState(brand) ? brand : "",
    coverage: coverage === "covered" || coverage === "weak" || coverage === "none" ? coverage : "",
    notTracked: p.get("notTracked") === "1",
    search: (p.get("search") ?? "").slice(0, 200),
    sort: p.get("sort"),
    dir: p.get("dir"),
    page: Math.max(1, Math.floor(Number(p.get("page")) || 1)),
    size: Math.min(PAGE_MAX, Math.max(10, Math.floor(Number(p.get("size")) || 50))),
  };
}

const COVERAGE_RANK = { covered: 3, weak: 2, none: 1 } as const;

/** One page of the table after the filters, the search (query and EVERY keyword that led to it) and the sort. */
export function queryTable(
  b: Built,
  q: TableQuery,
  tracked: Set<string>,
  coverage: Map<string, CoverageRow>,
): { rows: FanoutQueryRow[]; total: number; page: number; pages: number; untracked: number } {
  const search = String(q.search ?? "").trim().toLowerCase();
  const isTracked = (r: FanoutQueryRow) => tracked.has(r.key);
  let untracked = 0;
  for (const r of b.rows) if (!isTracked(r)) untracked++;
  let rows = b.rows.filter((r) => {
    if (q.engine === "real" && r.predictedOnly) return false;
    if (q.engine && q.engine !== "real" && !r.engines.includes(q.engine)) return false;
    if (q.brand && bestBrand(r) !== q.brand) return false;
    if (q.notTracked && isTracked(r)) return false;
    if (q.coverage && (coverage.get(r.key)?.level ?? null) !== q.coverage) return false;
    if (search && !r.key.includes(search) && !(b.keywords.get(r.key) ?? "").includes(search)) return false;
    return true;
  });
  const col = (SORT_COLS as readonly string[]).includes(String(q.sort)) ? (q.sort as SortCol) : null;
  if (col) {
    const sign = q.dir === "asc" ? 1 : -1;
    const value = (r: FanoutQueryRow): number | string | null => {
      switch (col) {
        case "query":
          return r.query.toLowerCase();
        case "engines":
          return r.engines.length;
        case "keywords":
          return r.keywordCount;
        case "brand":
          return brandSortValue(r);
        case "tracked":
          return isTracked(r) ? 1 : 0;
        case "coverage": {
          const c = coverage.get(r.key);
          return c ? COVERAGE_RANK[c.level] : null;
        }
        case "seen":
          return r.lastSeen;
      }
    };
    rows = [...rows].sort((a, x) => {
      const va = value(a);
      const vb = value(x);
      // Empty values sink to the bottom either way (the app's table order, components/ui/tableSort).
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "string" || typeof vb === "string") return sign * String(va).localeCompare(String(vb)) || a.query.localeCompare(x.query);
      return sign * (va - vb) || a.query.localeCompare(x.query);
    });
  }
  const size = q.size ?? 50;
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, q.page ?? 1), pages);
  const slice = rows.slice((page - 1) * size, page * size).map((r) => ({ ...r, tracked: isTracked(r), coverage: coverage.get(r.key) ?? null }));
  return { rows: slice, total, page, pages, untracked };
}

/** The CSV of every row a table query matches (no paging). */
export function csvRows(rows: FanoutQueryRow[]): { headers: string[]; rows: (string | number)[][] } {
  return {
    headers: ["Fan-out query", "Engines", "Predicted only", "Keywords", "From keywords", "Your brand", "Tracked in AI Visibility", "Coverage", "Best page", "Times seen", "Last seen"],
    rows: rows.map((r) => [
      r.query,
      r.engines.map((e) => ENGINE_LABEL[e]).join(", "),
      r.predictedOnly ? "yes" : "no",
      r.keywordCount,
      [...new Set(r.from.map((f) => f.keyword))].join(" | "),
      brandText(r),
      r.tracked ? "yes" : "no",
      r.coverage ? COVERAGE_LABEL[r.coverage.level] : "",
      r.coverage?.url ?? "",
      r.times,
      r.lastSeen.slice(0, 10),
    ]),
  };
}
