// What the Bing page shows (lib/bing/metrics): totals from the daily numbers, positions weighted from
// the query rows (skipping what has none), the weekly windowing, deltas, tables and notes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aggregateWeeks, bingTotals, bingWindow, buildBingMetrics, positionBuckets, rowPositions, topQueriesForPages, totalsDelta } from "../metrics";
import { queryKey } from "@/lib/search/keys";
import type { BingSnapshot, BingWeekRow } from "../types";

const row = (date: string, key: string, clicks: number, impressions: number, pos: number | null, cpos: number | null = pos): BingWeekRow => ({ date, key, clicks, impressions, impressionPosition: pos, clickPosition: cpos });

/** Generated 2026-12-05: the windows are 5 Nov–2 Dec and 8 Oct–4 Nov. */
function snapshot(over: Partial<BingSnapshot> = {}): BingSnapshot {
  const daily = [];
  for (let d = Date.UTC(2026, 9, 8); d <= Date.UTC(2026, 11, 3); d += 86_400_000) daily.push({ date: new Date(d).toISOString().slice(0, 10), clicks: 10, impressions: 100 });
  return {
    version: 1,
    siteUrl: "sc-domain:example.com",
    bingSite: "https://example.com/",
    rev: 3,
    generatedAt: "2026-12-05T10:00:00.000Z",
    daily,
    queries: [
      // Current window (weeks 6, 13, 20, 27 Nov), and one week after it that must not count.
      row("2026-11-06", "Best Tents", 10, 100, 4),
      row("2026-11-13", "best  tents", 30, 300, 2),
      row("2026-11-20", "stoves", 0, 50, 8, null),
      row("2026-11-27", "stoves", 5, 0, null, 3),
      row("2026-12-04", "best tents", 999, 9999, 1),
      // Previous window.
      row("2026-10-30", "best tents", 20, 400, 6),
      row("2026-10-09", "stoves", 4, 100, 10),
    ],
    pages: [row("2026-11-13", "https://example.com/tents", 40, 400, 3), row("2026-10-30", "https://www.example.com/tents/", 20, 400, 6)],
    queryPages: [{ query: "best tents", rows: [row("2026-11-13", "https://example.com/tents", 25, 250, 2), row("2026-11-13", "https://example.com/guide", 5, 50, 3)] }],
    queryPagesState: "ready",
    crawl: [],
    crawlIssues: [],
    links: null,
    sitemaps: [],
    quota: { daily: 100, monthly: 1300 },
    failed: [],
    ...over,
  };
}

describe("adding up weekly rows", () => {
  it("queries group on queryKey (case and spaces), keep the first spelling, and only the weeks given", () => {
    const agg = aggregateWeeks(snapshot().queries, new Set(["2026-11-06", "2026-11-13"]), queryKey);
    const tents = agg.get("best tents")!;
    assert.equal(tents.text, "Best Tents");
    assert.equal(tents.clicks, 40);
    assert.equal(tents.impressions, 400);
    // (4 × 100 + 2 × 300) ÷ 400
    assert.equal(tents.position, 2.5);
    // (4 × 10 + 2 × 30) ÷ 40
    assert.equal(tents.clickPosition, 2.5);
    assert.equal(agg.has("stoves"), false);
  });

  it("rows with no impressions or no position don't count towards position; -1 click positions are skipped", () => {
    const p = rowPositions([row("w", "a", 0, 50, 8, null), row("w", "a", 5, 0, null, 3), row("w", "a", 0, 0, 2, 2)], null);
    assert.deepEqual(p, { position: 8, clickPosition: 3 });
    assert.deepEqual(rowPositions([row("w", "a", 0, 0, null, null)], null), { position: null, clickPosition: null });
  });

  it("the scale multiplies positions (×0.1 if Bing's turn out to be tenths)", () => {
    const agg = aggregateWeeks([row("w", "a", 1, 10, 17)], null, queryKey, 0.1);
    assert.ok(Math.abs(agg.get("a")!.position! - 1.7) < 1e-9);
  });
});

describe("the window's totals and delta", () => {
  it("clicks and impressions come from the daily totals of the window's 28 days", () => {
    const s = snapshot();
    const w = bingWindow(s, { cur: { startDate: "2026-11-05", endDate: "2026-12-02" }, prev: { startDate: "2026-10-08", endDate: "2026-11-04" } });
    assert.deepEqual(w.weeks.cur, ["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"]);
    assert.deepEqual(w.weeks.prev, ["2026-10-09", "2026-10-30"]);
    assert.deepEqual(w.days, { cur: 28, prev: 28 });
    assert.equal(w.label, "Bing: 4 weeks to 27 Nov");
    const t = bingTotals(s.daily, s.queries, w.cur, new Set(w.weeks.cur));
    assert.equal(t.clicks, 280);
    assert.equal(t.impressions, 2800);
    assert.equal(t.ctr, 0.1);
    // (4 × 100 + 2 × 300 + 8 × 50) ÷ 450; the 0-impression row is skipped.
    assert.ok(Math.abs(t.position! - 1400 / 450) < 1e-9);
    // (4 × 10 + 2 × 30 + 3 × 5) ÷ 45; the -1 row is skipped.
    assert.ok(Math.abs(t.clickPosition! - 115 / 45) < 1e-9);
  });

  it("the delta is Search Console's: percentage change, position flipped; no position means no position delta", () => {
    const d = totalsDelta({ clicks: 100, impressions: 1000, ctr: 0.1, position: 10 }, { clicks: 150, impressions: 1000, ctr: 0.15, position: 8 });
    assert.equal(d.clicks, 50);
    assert.equal(d.impressions, 0);
    assert.ok(Math.abs(d.ctr - 50) < 1e-9);
    assert.equal(d.position, 20, "8 is better than 10");
    assert.equal(totalsDelta({ clicks: 0, impressions: 0, ctr: 0, position: null }, { clicks: 1, impressions: 1, ctr: 1, position: 3 }).position, 0);
  });

  it("buckets count queries by position, skipping none", () => {
    assert.deepEqual(positionBuckets([1, 3, 3.1, 10, 11, 20, 20.5, null]).map((b) => b.count), [2, 2, 2, 1]);
  });
});

describe("buildBingMetrics", () => {
  it("everything the Bing page needs, rounded to one decimal where Bing's positions show", () => {
    const m = buildBingMetrics(snapshot(), null);
    assert.equal(m.state, "ok");
    assert.equal(m.totals.clicks, 280);
    assert.equal(m.previous.clicks, 280);
    assert.equal(m.totals.position, 3.1);
    assert.equal(m.window.label, "Bing: 4 weeks to 27 Nov");
    assert.equal(m.property.displayName, "example.com");
    assert.equal(m.property.baseUrl, "https://example.com/");
    assert.equal(m.daily.length, snapshot().daily.length, "every day, for trends");
    assert.deepEqual(m.weekly.map((w) => w.date), ["2026-10-09", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27", "2026-12-04"]);
    assert.equal(m.quota?.daily, 100);
  });

  it("top queries carry their previous numbers and, for the top ones, their pages", () => {
    const m = buildBingMetrics(snapshot(), null);
    const tents = m.topQueries.find((q) => queryKey(q.query) === "best tents")!;
    assert.equal(tents.clicks, 40);
    assert.equal(tents.previous.clicks, 20);
    assert.equal(tents.previous.position, 6);
    assert.deepEqual(tents.pages, [
      { page: "https://example.com/tents", clicks: 25, impressions: 250, position: 2 },
      { page: "https://example.com/guide", clicks: 5, impressions: 50, position: 3 },
    ]);
    assert.equal(m.topQueries.find((q) => q.query === "stoves")?.pages, null, "pages are only fetched for the top 25");
    assert.equal(m.topQueries[0].query, "Best Tents", "most clicks first");
  });

  it("pages match across www and a trailing slash", () => {
    const m = buildBingMetrics(snapshot(), null);
    assert.equal(m.topPages.length, 1);
    assert.equal(m.topPages[0].previous.clicks, 20);
  });

  it("says what its numbers are: weekly rows, Chat in totals, the unverified position scale", () => {
    const ids = buildBingMetrics(snapshot(), null).notes.map((n) => n.id);
    assert.deepEqual(ids, ["weekly", "chat", "position_scale"]);
  });

  it("and what's missing: pages loading, a short window, parts that failed, a narrower property", () => {
    const s = snapshot({ queryPagesState: "loading", queryPages: null, failed: ["crawlIssues", "quota"], siteUrl: "https://example.com/blog/", daily: snapshot().daily.slice(-20) });
    const notes = buildBingMetrics(s, null).notes;
    assert.deepEqual(notes.map((n) => n.id), ["weekly", "chat", "position_scale", "query_pages", "partial_window", "prefix_property", "failed_parts"]);
    assert.match(notes.find((n) => n.id === "failed_parts")!.text, /crawl issues, submission quota/);
    assert.match(notes.find((n) => n.id === "prefix_property")!.text, /whole site example\.com; this Search Console property covers example\.com\/blog only/);
    assert.match(notes.find((n) => n.id === "partial_window")!.text, /for 19 of the 28 days/);
  });

  it("the top queries for their pages: by clicks in the current window", () => {
    assert.deepEqual(topQueriesForPages(snapshot(), new Date("2026-12-05T10:00:00Z"), 25), ["Best Tents", "stoves"]);
    assert.deepEqual(topQueriesForPages(snapshot(), new Date("2026-12-05T10:00:00Z"), 1), ["Best Tents"]);
  });
});
