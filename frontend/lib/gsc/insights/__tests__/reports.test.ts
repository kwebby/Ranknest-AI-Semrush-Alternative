// aggregateByQuery in lib/gsc/reports.ts went from O(n²) to one pass. The reports built on it must
// not change: the same page attributed to every query (first row wins a tie, duplicate pairs read
// as the first one), the same totals and positions — and 25k rows must stay fast.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMetrics, buildReport } from "@/lib/gsc/reports";
import type { GscDataset, QueryPageRow, RankHigherReport } from "@/lib/gsc/types";

/** The aggregation exactly as it was before (rows.find inside the loop), as the reference. */
function legacyAggregate(rows: QueryPageRow[]) {
  const byQuery = new Map<string, { query: string; clicks: number; impressions: number; position: number; page: string; _w: number }>();
  for (const row of rows) {
    const agg = byQuery.get(row.query);
    if (agg) {
      agg.clicks += row.clicks;
      agg.impressions += row.impressions;
      agg.position += row.position * row.impressions;
      agg._w += row.impressions;
      if (row.clicks > (rows.find((r) => r.page === agg.page && r.query === agg.query)?.clicks ?? 0)) agg.page = row.page;
    } else {
      byQuery.set(row.query, { query: row.query, clicks: row.clicks, impressions: row.impressions, position: row.position * row.impressions, page: row.page, _w: row.impressions });
    }
  }
  return [...byQuery.values()].map((a) => ({ query: a.query, clicks: a.clicks, impressions: a.impressions, position: a._w ? a.position / a._w : 0, page: a.page }));
}

/** Deterministic pseudo-random rows: many pages per query, ties, and repeated query+page pairs. */
function rows(n: number, seed = 7): QueryPageRow[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  return Array.from({ length: n }, () => {
    const q = Math.floor(rnd() * (n / 6));
    const p = Math.floor(rnd() * 12);
    const impressions = 1 + Math.floor(rnd() * 400);
    const clicks = Math.floor(rnd() * 6);
    return { query: `q${q}`, page: `https://example.com/p${p}`, clicks, impressions, ctr: clicks / impressions, position: 1 + rnd() * 40 };
  });
}

describe("aggregateByQuery (one pass)", () => {
  it("attributes every query to the same page as before, with the same totals", () => {
    const current = rows(3000);
    const dataset: GscDataset = { current, previous: rows(3000, 11), daily: [], windowDays: 28 };
    const legacy = new Map(legacyAggregate(current).map((a) => [a.query, a]));
    const rank = buildReport("rank-higher", dataset) as RankHigherReport;
    assert.ok(rank.items.length > 100);
    for (const item of rank.items) {
      const ref = legacy.get(item.keyword)!;
      assert.equal(item.page, ref.page, item.keyword);
      assert.equal(item.clicks, ref.clicks);
      assert.equal(item.impressions, ref.impressions);
      assert.equal(item.position, Math.round(10 * ref.position) / 10);
    }
    const metrics = buildMetrics(dataset);
    for (const q of metrics.topQueries) assert.equal(q.page, legacy.get(q.query)!.page);
    const trends = buildReport("search-trends", dataset);
    assert.equal(trends.type, "search-trends");
  });

  it("handles a repeated query+page pair the way rows.find did (the first row's clicks)", () => {
    const r = (page: string, clicks: number): QueryPageRow => ({ query: "kw", page, clicks, impressions: 100, ctr: 0, position: 15 });
    const current = [r("https://example.com/a", 1), r("https://example.com/b", 3), r("https://example.com/a", 9), r("https://example.com/b", 2), r("https://example.com/c", 4)];
    const dataset: GscDataset = { current, previous: [], daily: [], windowDays: 28 };
    const item = (buildReport("rank-higher", dataset) as RankHigherReport).items[0];
    assert.equal(item.page, legacyAggregate(current)[0].page);
  });

  it("takes milliseconds on 25k rows", () => {
    const dataset: GscDataset = { current: rows(25_000), previous: rows(25_000, 3), daily: [], windowDays: 28 };
    const t = performance.now();
    for (const type of ["strikers", "get-more-clicks", "search-trends", "rank-higher"] as const) buildReport(type, dataset);
    buildMetrics(dataset);
    const ms = performance.now() - t;
    assert.ok(ms < 1500, `five builds on 25k rows took ${Math.round(ms)} ms`);
  });
});
