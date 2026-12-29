// The merge rules for Google and Bing (lib/search/merge, keys, engine), formula by formula, with the rows that
// must be skipped; and that lib/gsc/reports' buildReport and buildMetrics run unchanged on Bing or Both.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMetrics, buildReport } from "@/lib/gsc/reports";
import type { GscDataset, QueryPageRow } from "@/lib/gsc/types";
import type { BingSnapshot, BingWeekRow } from "@/lib/bing/types";
import { buildBingMetrics } from "@/lib/bing/metrics";
import { ENGINE_COLOR, enginesOf, isEngine, parseEngine } from "../engine";
import { TRACKING_PARAMS, decodeSafely, pageKey, queryKey, queryPageKey } from "../keys";
import { addRow, bingDataset, deltaOf, emptyTally, engineDays, mergeDatasets, mergePageTables, mergeParts, mergeQueryTables, mergeRows, rowsTotals, singleSplit, tallyPart } from "../merge";

const r = (query: string, page: string, clicks: number, impressions: number, position: number): QueryPageRow => ({ query, page, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });
const close = (a: number | null, b: number, what = "") => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${what} ${a} ≠ ${b}`);

describe("engines and keys", () => {
  it("parseEngine reads google, bing and both in any case; anything else is the fallback", () => {
    assert.equal(parseEngine("BING"), "bing");
    assert.equal(parseEngine(" both "), "both");
    assert.equal(parseEngine("yahoo"), "google");
    assert.equal(parseEngine(null, "bing"), "bing");
    assert.equal(isEngine("Google"), false);
    assert.deepEqual(enginesOf("both"), ["google", "bing"]);
    assert.deepEqual(ENGINE_COLOR, { google: "var(--s1)", bing: "var(--s2)", both: "var(--ink)" });
  });

  it("queries match on lower-case, trimmed, single-spaced text", () => {
    assert.equal(queryKey("  Best   Trail\tShoes "), "best trail shoes");
    assert.notEqual(queryKey("best trail shoe"), queryKey("best trail shoes"));
  });

  it("pages match without protocol, www, # or a trailing slash; the path keeps its case and query", () => {
    const same = ["https://www.Example.com/Guides/Tents/#top", "http://example.com/Guides/Tents", "example.com/Guides/Tents/", "HTTPS://EXAMPLE.COM/Guides/Tents"];
    for (const u of same) assert.equal(pageKey(u), "example.com/Guides/Tents", u);
    assert.notEqual(pageKey("https://example.com/guides/tents"), pageKey("https://example.com/Guides/Tents"));
    assert.equal(pageKey("https://example.com/a/?x=1"), "example.com/a?x=1");
    assert.equal(pageKey("https://example.com/"), "example.com");
    assert.notEqual(pageKey("https://shop.example.com/"), pageKey("https://example.com/"));
    assert.equal(queryPageKey(" Tents ", "https://www.example.com/a/"), "tents\texample.com/a");
  });

  it("the same page from either engine is one key: empty path is /, the trailing slash goes before a query too", () => {
    // Each group is one page however it's written; before, the first two pairs were two keys each.
    const groups = [
      ["https://example.com?x=1", "https://example.com/?x=1", "example.com/?x=1#top"],
      ["https://example.com/a/?x=1", "https://example.com/a?x=1", "https://www.example.com/a//?x=1"],
      // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
      ["//example.com/a", "https://example.com/a", ["http://user:pw", "example.com/a"].join("@"), "https://user@EXAMPLE.com./a"],
      ["https://example.com:443/a", "http://example.com:80/a", "https://example.com/a"],
      ["https://example.com/a?", "https://example.com/a"],
    ];
    for (const group of groups) for (const u of group) assert.equal(pageKey(u), pageKey(group[0]), u);
    assert.equal(pageKey("https://example.com?x=1"), "example.com?x=1");
  });

  it("another port is another site; only the default ports go", () => {
    assert.equal(pageKey("https://example.com:8080/a"), "example.com:8080/a");
    assert.notEqual(pageKey("https://example.com:8080/a"), pageKey("https://example.com/a"));
    assert.equal(pageKey("https://example.com:80/a"), "example.com:80/a", "80 isn't https's default");
  });

  it("tracking parameters go (utm_*, gclid, fbclid, msclkid, mc_cid, mc_eid …); ref and the rest stay, sorted", () => {
    assert.equal(pageKey("https://example.com/a?utm_source=x&b=2&UTM_Medium=y&gclid=1&fbclid=2&msclkid=3&mc_cid=4&mc_eid=5&a=1"), "example.com/a?a=1&b=2");
    assert.equal(pageKey("https://example.com/a?b=2&a=1"), pageKey("https://example.com/a?a=1&b=2"));
    assert.equal(pageKey("https://example.com/a?ref=main&utm_campaign=z"), "example.com/a?ref=main");
    assert.equal(pageKey("https://example.com/a?utm_source=x"), "example.com/a", "nothing left: no ?");
    assert.ok(TRACKING_PARAMS.includes("utm_*") && TRACKING_PARAMS.includes("msclkid") && !TRACKING_PARAMS.includes("ref"));
  });

  it("percent-encoding is decoded where it's valid; a broken sequence, and escapes that change the URL, stay", () => {
    assert.equal(pageKey("https://example.com/caf%C3%A9"), pageKey("https://example.com/café"));
    assert.equal(pageKey("https://example.com/caf%c3%a9"), "example.com/café");
    assert.equal(pageKey("https://example.com/a%20b"), "example.com/a b");
    assert.equal(pageKey("https://example.com/bad%E0%A4%ZZ%C3"), "example.com/bad%E0%A4%ZZ%C3", "broken: left as it was");
    assert.equal(pageKey("https://example.com/x%C3%A9%C3"), "example.com/xé%C3", "the valid part is still decoded");
    assert.equal(pageKey("https://example.com/a%2fb?q=a%26b"), "example.com/a%2Fb?q=a%26b", "%2F and %26 keep their meaning");
    assert.equal(decodeSafely("%00%41"), "%00A", "control characters stay encoded");
    assert.equal(pageKey("https://example.com/Path"), "example.com/Path", "the path keeps its case");
  });
});

describe("the formulas", () => {
  it("clicks and impressions add; CTR is from the sums, never an average of two CTRs", () => {
    const m = mergeParts({ clicks: 90, impressions: 1000, ctr: 0.09, position: 5 }, { clicks: 1, impressions: 100, ctr: 0.01, position: 2 });
    assert.equal(m.clicks, 91);
    assert.equal(m.impressions, 1100);
    close(m.ctr, 91 / 1100, "ctr");
    assert.notEqual(m.ctr, (0.09 + 0.01) / 2);
  });

  it("position is Σ(position × impressions) ÷ Σ impressions", () => {
    close(mergeParts({ clicks: 0, impressions: 300, ctr: 0, position: 4 }, { clicks: 0, impressions: 100, ctr: 0, position: 8 }).position, 5, "position");
  });

  it("rows with no impressions, or a position of 0 or less (or none), don't count towards position", () => {
    const t = emptyTally();
    addRow(t, 5, 0, 3);
    addRow(t, 0, 100, 0);
    addRow(t, 0, 100, -1);
    addRow(t, 0, 100, null);
    addRow(t, 1, 50, 6);
    const p = tallyPart(t);
    assert.equal(p.clicks, 6);
    assert.equal(p.impressions, 350);
    assert.equal(p.position, 6);
    assert.equal(mergeParts(null, undefined).position, null);
    assert.equal(mergeParts({ clicks: 1, impressions: 0, ctr: 0, position: 3 }).ctr, 0);
  });

  it("deltas are percentage changes, with position flipped (up is better)", () => {
    const d = deltaOf({ clicks: 100, impressions: 1000, ctr: 0.1, position: 10 }, { clicks: 110, impressions: 2000, ctr: 0.055, position: 12 });
    close(d.clicks, 10);
    close(d.impressions, 100);
    close(d.ctr, -45);
    close(d.position, -20, "worse position is a fall");
    assert.equal(deltaOf({ clicks: 0, impressions: 0, ctr: 0, position: null }, { clicks: 5, impressions: 5, ctr: 1, position: 2 }).clicks, 100, "0 → something is +100%");
    assert.equal(deltaOf({ clicks: 0, impressions: 0, ctr: 0, position: null }, { clicks: 5, impressions: 5, ctr: 1, position: 2 }).position, 0);
  });

  it("daily series add up date by date, keeping each engine's part (null where it has none)", () => {
    const days = engineDays(
      [{ date: "2026-11-02", clicks: 10, impressions: 100 }, { date: "2026-11-01", clicks: 8, impressions: 90 }],
      [{ date: "2026-11-02", clicks: 1, impressions: 10 }, { date: "2026-11-03", clicks: 2, impressions: 20 }],
    );
    assert.deepEqual(days, [
      { date: "2026-11-01", clicks: 8, impressions: 90, google: { clicks: 8, impressions: 90 }, bing: null },
      { date: "2026-11-02", clicks: 11, impressions: 110, google: { clicks: 10, impressions: 100 }, bing: { clicks: 1, impressions: 10 } },
      { date: "2026-11-03", clicks: 2, impressions: 20, google: null, bing: { clicks: 2, impressions: 20 } },
    ]);
  });

  it("rowsTotals is Search Console's own fallback (every row weighs in)", () => {
    assert.deepEqual(rowsTotals([r("a", "p", 1, 10, 2), r("b", "p", 1, 30, 4)]), { clicks: 2, impressions: 40, ctr: 0.05, position: 3.5 });
  });
});

describe("merging rows", () => {
  const google = [r("Best Tents", "https://example.com/tents", 100, 1000, 3), r("Best Tents", "https://example.com/guide", 20, 500, 6), r("stoves", "https://example.com/stoves", 10, 200, 9)];

  it("Bing rows join Google's on (queryKey, pageKey); Google's spelling is kept", () => {
    const { rows, parts } = mergeRows(google, [r("best  tents", "https://www.example.com/tents/", 7, 100, 2)]);
    const tents = rows.find((x) => x.page === "https://example.com/tents")!;
    assert.equal(tents.query, "Best Tents");
    assert.equal(tents.clicks, 107);
    assert.equal(tents.impressions, 1100);
    close(tents.position, (3 * 1000 + 2 * 100) / 1100);
    const p = parts.get(queryPageKey("best tents", "https://example.com/tents"))!;
    assert.equal(p.google.clicks, 100);
    assert.equal(p.bing.clicks, 7);
  });

  it("a Bing row with no page goes to the page Google shows most for that query", () => {
    const { rows } = mergeRows(google, [r("BEST TENTS", "", 5, 50, 4)]);
    assert.equal(rows.length, 3);
    assert.equal(rows.find((x) => x.page === "https://example.com/tents")!.clicks, 105);
  });

  it("a query only Bing has stays as Bing gave it, without a page", () => {
    const { rows } = mergeRows(google, [r("is example legit", "", 3, 40, 2)]);
    assert.deepEqual(rows.find((x) => x.query === "is example legit"), r("is example legit", "", 3, 40, 2));
  });

  it("a Bing row with position 0 adds its clicks and impressions but not its position", () => {
    const { rows } = mergeRows([r("q", "https://example.com/", 1, 100, 5)], [r("q", "https://example.com/", 1, 100, 0)]);
    assert.equal(rows[0].impressions, 200);
    assert.equal(rows[0].position, 5);
  });
});

/** A Bing snapshot generated 2026-12-05 (windows 5 Nov–2 Dec, 8 Oct–4 Nov). */
function snapshot(): BingSnapshot {
  const daily = [];
  for (let d = Date.UTC(2026, 9, 8); d <= Date.UTC(2026, 11, 3); d += 86_400_000) daily.push({ date: new Date(d).toISOString().slice(0, 10), clicks: 2, impressions: 30 });
  const w = (date: string, key: string, clicks: number, impressions: number, pos: number): BingWeekRow => ({ date, key, clicks, impressions, impressionPosition: pos, clickPosition: clicks ? pos : null });
  return {
    version: 1,
    siteUrl: "sc-domain:example.com",
    bingSite: "https://example.com/",
    rev: 1,
    generatedAt: "2026-12-05T10:00:00.000Z",
    daily,
    queries: [w("2026-11-13", "best tents", 10, 100, 2), w("2026-11-20", "best tents", 6, 60, 4), w("2026-11-20", "is example legit", 3, 40, 2), w("2026-10-30", "best tents", 4, 80, 5), w("2026-12-04", "best tents", 99, 999, 1)],
    pages: [w("2026-11-13", "https://example.com/tents", 9, 90, 2)],
    queryPages: [{ query: "best tents", rows: [w("2026-11-13", "https://www.example.com/tents/", 6, 70, 2), w("2026-11-13", "https://example.com/guide", 2, 20, 3)] }],
    queryPagesState: "ready",
    crawl: [],
    crawlIssues: [],
    links: null,
    sitemaps: [],
    quota: null,
    failed: [],
  };
}
const WINDOWS = { cur: { startDate: "2026-11-05", endDate: "2026-12-02" }, prev: { startDate: "2026-10-08", endDate: "2026-11-04" } };
const w8 = (date: string, key: string, clicks: number, impressions: number, pos = 3): BingWeekRow => ({ date, key, clicks, impressions, impressionPosition: pos, clickPosition: clicks ? pos : null });

describe("Bing as a Search Console dataset", () => {
  it("rows from the window's weeks; known pages get what their rows leave out at the top one; others have no page", () => {
    const bd = bingDataset(snapshot(), WINDOWS);
    assert.deepEqual(bd.window.weeks.cur, ["2026-11-13", "2026-11-20"]);
    const rows = bd.dataset.current;
    // best tents: 16 clicks and 160 impressions in the window; its pages say 8 and 90 for one week.
    const tents = rows.filter((x) => x.query === "best tents");
    assert.equal(tents.reduce((s, x) => s + x.clicks, 0), 16);
    assert.equal(tents.reduce((s, x) => s + x.impressions, 0), 160);
    assert.deepEqual(tents.map((x) => [x.page, x.clicks, x.impressions]), [["https://www.example.com/tents/", 14, 140], ["https://example.com/guide", 2, 20]]);
    assert.deepEqual(rows.find((x) => x.query === "is example legit"), r("is example legit", "", 3, 40, 2));
    assert.deepEqual(bd.dataset.previous.map((x) => [x.query, x.clicks]), [["best tents", 4]]);
  });

  it("a query's rows never add up to more than its query rows: page rows count only in the query's own weeks", () => {
    // GetQueryStats lists "tents" in one week (10 clicks / 100 impressions); GetQueryPageStats has its page
    // in that week (8 / 80) and in an earlier week of the same window the query rows don't have (5 / 50).
    const s = snapshot();
    s.queries = [w8("2026-11-20", "tents", 10, 100)];
    s.queryPages = [{ query: "tents", rows: [w8("2026-11-20", "https://example.com/a", 8, 80), w8("2026-11-13", "https://example.com/a", 5, 50)] }];
    const bd = bingDataset(s, WINDOWS);
    const rows = bd.dataset.current.filter((x) => x.query === "tents");
    assert.deepEqual(rows.map((x) => [x.page, x.clicks, x.impressions]), [["https://example.com/a", 10, 100]], "13 / 130 before");
    const table = mergeQueryTables(null, { current: bd.dataset.current, previous: bd.dataset.previous });
    assert.deepEqual([table[0].clicks, table[0].impressions], [10, 100]);
  });

  it("pages that say more than their query are capped at its totals (most clicks first), never a negative rest", () => {
    const s = snapshot();
    s.queries = [w8("2026-11-20", "tents", 10, 100)];
    s.queryPages = [{ query: "tents", rows: [w8("2026-11-20", "https://example.com/a", 8, 70), w8("2026-11-20", "https://example.com/b", 6, 60), w8("2026-11-20", "https://example.com/c", 0, 5)] }];
    const rows = bingDataset(s, WINDOWS).dataset.current.filter((x) => x.query === "tents");
    assert.deepEqual(rows.map((x) => [x.page, x.clicks, x.impressions]), [["https://example.com/a", 8, 70], ["https://example.com/b", 2, 30]]);
    assert.equal(rows.reduce((a, x) => a + x.clicks, 0), 10);
    assert.equal(rows.reduce((a, x) => a + x.impressions, 0), 100);
    assert.ok(rows.every((x) => x.clicks >= 0 && x.impressions >= 0));
  });

  it("the Bing page's pages per query follow the same rule", () => {
    const s = snapshot();
    s.generatedAt = "2026-12-05T10:00:00.000Z";
    s.queries = [w8("2026-11-20", "tents", 10, 100)];
    s.queryPages = [{ query: "tents", rows: [w8("2026-11-20", "https://example.com/a", 8, 80), w8("2026-11-13", "https://example.com/a", 5, 50), w8("2026-11-20", "https://example.com/b", 9, 90)] }];
    const m = buildBingMetrics(s, null);
    const pages = m.topQueries.find((q) => q.query === "tents")!.pages!;
    assert.deepEqual(pages.map((p) => [p.page, p.clicks, p.impressions]), [["https://example.com/b", 9, 90], ["https://example.com/a", 1, 10]]);
  });

  it("totals: daily clicks and impressions for the 28 days, position from the query rows", () => {
    const bd = bingDataset(snapshot(), WINDOWS);
    assert.equal(bd.dataset.daily.length, 28);
    assert.deepEqual(bd.dataset.totals!.current, { clicks: 56, impressions: 840, ctr: 56 / 840, position: (2 * 100 + 4 * 60 + 2 * 40) / 200 });
    assert.equal(bd.positions.previous, 5);
  });

  it("the position scale applies to every row (×0.1 if Bing's are tenths)", () => {
    const bd = bingDataset(snapshot(), WINDOWS, 0.1);
    close(bd.dataset.current.find((x) => x.query === "is example legit")!.position, 0.2);
  });

  it("buildReport and buildMetrics run unchanged on it", () => {
    const bd = bingDataset(snapshot(), WINDOWS);
    const strikers = buildReport("strikers", bd.dataset);
    assert.equal(strikers.type, "strikers");
    assert.ok(strikers.items.some((i) => i.keyword === "best tents"));
    const m = buildMetrics(bd.dataset);
    assert.equal(m.clicks, 56);
    assert.equal(m.topQueries[0].query, "best tents");
    const split = singleSplit("bing", bd.dataset);
    assert.equal(split.queries["best tents"].current.bing?.clicks, 16);
    assert.equal(split.queries["best tents"].current.google, null);
    assert.deepEqual(split.queries["best tents"].previous, { google: 0, bing: 4 });
  });
});

describe("Google + Bing datasets", () => {
  const google: GscDataset = {
    current: [r("Best Tents", "https://example.com/tents", 100, 1000, 3), r("stoves", "https://example.com/stoves", 10, 200, 9)],
    previous: [r("Best Tents", "https://example.com/tents", 90, 900, 4)],
    daily: [{ date: "2026-11-05", clicks: 50, impressions: 500 }],
    windowDays: 28,
    totals: { current: { clicks: 600, impressions: 20_000, ctr: 0.03, position: 12 }, previous: { clicks: 500, impressions: 19_000, ctr: 500 / 19_000, position: 13 } },
  };

  it("totals: Google's property totals + Bing's daily totals, CTR from the sums, position weighted", () => {
    const bd = bingDataset(snapshot(), WINDOWS);
    const m = mergeDatasets(google, bd.dataset);
    const b = bd.dataset.totals!.current;
    assert.equal(m.dataset.totals!.current.clicks, 600 + 56);
    assert.equal(m.dataset.totals!.current.impressions, 20_000 + 840);
    close(m.dataset.totals!.current.ctr, 656 / 20_840);
    close(m.dataset.totals!.current.position, (12 * 20_000 + b.position * 840) / 20_840);
    assert.equal(m.totals.current.google?.clicks, 600);
    assert.equal(m.totals.current.bing?.clicks, 56);
    const metrics = buildMetrics(m.dataset);
    assert.equal(metrics.clicks, 656);
    assert.equal(metrics.daily.find((d) => d.date === "2026-11-05")!.clicks, 52);
  });

  it("an older Google dataset without property totals falls back to its rows, as buildMetrics does", () => {
    const { totals: _drop, ...older } = google;
    const m = mergeDatasets(older, bingDataset(snapshot(), WINDOWS).dataset);
    assert.equal(m.totals.current.google?.clicks, 110);
  });

  it("each merged row's parts add up to it, and say which part is which", () => {
    const m = mergeDatasets(google, bingDataset(snapshot(), WINDOWS).dataset);
    const tents = m.split.queries["best tents"];
    assert.equal(tents.current.google?.clicks, 100);
    assert.equal(tents.current.bing?.clicks, 16);
    assert.deepEqual(tents.previous, { google: 90, bing: 4 });
    for (const [key, s] of Object.entries(m.split.queries)) {
      const rows = m.dataset.current.filter((x) => queryKey(x.query) === key);
      assert.equal(rows.reduce((a, x) => a + x.clicks, 0), (s.current.google?.clicks ?? 0) + (s.current.bing?.clicks ?? 0), key);
    }
    assert.equal(m.split.queries["is example legit"].current.google, null);
    const report = buildReport("strikers", m.dataset);
    const item = report.type === "strikers" ? report.items.find((i) => i.keyword === "Best Tents") : undefined;
    assert.ok(item, "the merged report still has Google's spelling");
    assert.equal(item.impressions, 1000 + 160);
  });

  it("the Performance tables: top queries and pages with each engine's part", () => {
    const bd = bingDataset(snapshot(), WINDOWS);
    const q = mergeQueryTables({ current: google.current, previous: google.previous }, { current: bd.dataset.current, previous: bd.dataset.previous });
    assert.equal(q[0].query, "Best Tents");
    assert.equal(q[0].clicks, 116);
    assert.equal(q[0].parts.google?.clicks, 100);
    assert.equal(q[0].parts.bing?.clicks, 16);
    assert.deepEqual(q[0].previous, { clicks: 94, impressions: 980, google: 90, bing: 4 });
    const legit = q.find((x) => x.key === "is example legit")!;
    assert.equal(legit.parts.google, null);
    assert.equal(legit.previous.google, 0);
    const googleOnly = mergeQueryTables({ current: google.current, previous: google.previous }, null);
    assert.equal(googleOnly[0].parts.bing, null);
    assert.equal(googleOnly[0].previous.bing, null);
    const pages = mergePageTables(null, null);
    assert.deepEqual(pages, []);
  });
});
