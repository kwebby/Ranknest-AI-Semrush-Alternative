// The analytics explorer's totals and deltas (lib/gsc/analytics buildAnalytics), which /api/overview
// and /reports' Traffic Overview read: both windows are totalled the same way, from the by-date rows
// Search Console aggregates by property. The current window used to be totalled from the
// query×page rows (no anonymised queries, an impression once per page shown, 25,000 rows at most)
// and the previous one from a dimensionless (by-property) request, so on a site whose clicks grew
// 25% the tiles read −12.5%. Proved on a hand-sized fixture, then end to end through GET
// /api/overview with Google stubbed: same payload shape, the hand-calculated numbers.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { buildAnalytics, type AnalyticsInput } from "../analytics";
import { pctChange } from "../core";
import { rangeWindows } from "../ranges";
import type { SearchAnalyticsRow } from "../types";

const SITE = "sc-domain:shoes.example";
const near = (actual: number, expected: number, what: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} ≠ ${expected}`);

/* ───────────────────────────── the fixture, by hand ─────────────────────────────
 *
 * Current window, by date (Search Console's property totals):
 *   d1  300 clicks  10,000 impressions  position 8.0
 *   d2  350         12,000              7.5
 *   d3  350         13,000              7.0
 *   =  1,000 clicks, 35,000 impressions, CTR 1000/35000 = 2.857142…%,
 *      position (8×10000 + 7.5×12000 + 7×13000) / 35000 = 261000/35000 = 7.457142…
 *
 * The same window by query×page: 30% of the clicks came from anonymised queries, which these rows
 * leave out, and one search showed two of the site's pages, which these rows count twice:
 *   running shoes  /shoes       400 clicks  12,000 impressions  position 6
 *   running shoes  /blog/shoes   20          3,000              9
 *   trail shoes    /trail       280          9,000              7
 *   =  700 clicks, 24,000 impressions
 *
 * Previous window, by date:
 *   p1  250 clicks  11,000 impressions  position 8.4
 *   p2  250         11,000              8.0
 *   p3  300         13,000              7.6
 *   =  800 clicks, 35,000 impressions, CTR 800/35000 = 2.285714…%,
 *      position (8.4×11000 + 8×11000 + 7.6×13000) / 35000 = 279200/35000 = 7.977142…
 * and the dimensionless request for it: the same one row.
 *
 * Like with like: clicks (1000 − 800)/800 = +25%, impressions 0%, CTR +25%, position
 * −(7.457142… − 7.977142…)/7.977142… = 0.52/7.977142… = +6.518624…% (better).
 * The old basis: clicks (700 − 800)/800 = −12.5%, impressions (24000 − 35000)/35000 = −31.43%.
 */
const r = (keys: string[], clicks: number, impressions: number, position: number): SearchAnalyticsRow => ({
  keys,
  clicks,
  impressions,
  ctr: impressions ? clicks / impressions : 0,
  position,
});
const daily = [r(["2026-09-08"], 300, 10_000, 8), r(["2026-09-09"], 350, 12_000, 7.5), r(["2026-09-10"], 350, 13_000, 7)];
const queryPage = [
  r(["running shoes", "https://shoes.example/shoes"], 400, 12_000, 6),
  r(["running shoes", "https://shoes.example/blog/shoes"], 20, 3_000, 9),
  r(["trail shoes", "https://shoes.example/trail"], 280, 9_000, 7),
];
const previousDaily = [r(["2026-08-11"], 250, 11_000, 8.4), r(["2026-08-12"], 250, 11_000, 8), r(["2026-08-13"], 300, 13_000, 7.6)];
const previousTotals = [{ clicks: 800, impressions: 35_000, ctr: 800 / 35_000, position: 279_200 / 35_000 }];

const input = (over: Partial<AnalyticsInput> = {}): AnalyticsInput => ({
  siteUrl: SITE,
  displayName: "shoes.example",
  range: "28d",
  window: { startDate: "2026-09-08", endDate: "2026-09-10" },
  generatedAt: "2026-10-07T08:00:00.000Z",
  queryPage,
  countries: [r(["usa"], 600, 20_000, 7)],
  devices: [r(["MOBILE"], 700, 25_000, 7.2)],
  appearance: [],
  daily,
  previousTotals,
  previousDaily,
  ...over,
});

describe("buildAnalytics: totals and deltas", () => {
  const report = buildAnalytics(input());

  it("totals both windows from the by-date rows, as Search Console's own report does", () => {
    assert.deepEqual(
      { clicks: report.totals.clicks, impressions: report.totals.impressions },
      { clicks: 1000, impressions: 35_000 },
    );
    near(report.totals.ctr, 1000 / 35_000, "ctr");
    near(report.totals.position, 261_000 / 35_000, "position");
    assert.deepEqual(
      { clicks: report.previousTotals.clicks, impressions: report.previousTotals.impressions },
      { clicks: 800, impressions: 35_000 },
    );
    near(report.previousTotals.position, 279_200 / 35_000, "previous position");
    const charted = report.daily.reduce((s, d) => s + d.clicks, 0);
    assert.equal(report.totals.clicks, charted, "the tile and the chart under it agree");
  });

  it("gives the deltas the hand calculation gives", () => {
    near(report.delta.clicks, 25, "clicks");
    near(report.delta.impressions, 0, "impressions");
    near(report.delta.ctr, 25, "ctr");
    near(report.delta.position, (0.52 / (279_200 / 35_000)) * 100, "position (up = better)");
    assert.ok(report.delta.position > 6.5186 && report.delta.position < 6.5187);
  });

  it("not the old basis, which read a 25% rise as a 12.5% fall", () => {
    // What the old code computed: query×page now against the by-property total before.
    const oldClicks = pctChange(800, queryPage.reduce((s, x) => s + (x.clicks ?? 0), 0));
    const oldImpressions = pctChange(35_000, queryPage.reduce((s, x) => s + (x.impressions ?? 0), 0));
    assert.equal(oldClicks, -12.5);
    near(oldImpressions, -31.428571428571427, "old impressions");
    assert.notEqual(report.delta.clicks, oldClicks);
    assert.notEqual(report.delta.impressions, oldImpressions);
  });

  it("keeps the keyword views on the query×page rows", () => {
    assert.deepEqual(
      report.keywords.all.map((k) => [k.query, k.clicks, k.impressions, k.page]),
      [
        ["running shoes", 420, 15_000, "https://shoes.example/shoes"],
        ["trail shoes", 280, 9_000, "https://shoes.example/trail"],
      ],
    );
  });

  it("uses the dimensionless total when the previous by-date rows are missing — the same basis", () => {
    const fallback = buildAnalytics(input({ previousDaily: [] }));
    assert.equal(fallback.previousTotals.clicks, 800);
    near(fallback.delta.clicks, 25, "clicks");
    near(fallback.delta.position, report.delta.position, "position");
    assert.deepEqual(fallback.previousDaily, []);
  });

  it("an empty window is zeros, not an error", () => {
    const empty = buildAnalytics(input({ daily: [], queryPage: [], previousDaily: [], previousTotals: [] }));
    assert.deepEqual(empty.totals, { clicks: 0, impressions: 0, ctr: 0, position: 0 });
    assert.deepEqual(empty.delta, { clicks: 0, impressions: 0, ctr: 0, position: -0 });
  });

  it("returns the same report shape", () => {
    assert.deepEqual(Object.keys(report).sort(), [
      "appearance",
      "countries",
      "daily",
      "delta",
      "devices",
      "generatedAt",
      "keywords",
      "previousDaily",
      "previousTotals",
      "property",
      "range",
      "totals",
      "window",
    ]);
    for (const k of ["totals", "previousTotals"] as const) assert.deepEqual(Object.keys(report[k]), ["clicks", "impressions", "ctr", "position"]);
    assert.deepEqual(Object.keys(report.delta), ["clicks", "impressions", "ctr", "position"]);
    assert.deepEqual(Object.keys(report.keywords), ["all", "topTraffic", "topRanking", "emerging", "zeroClick"]);
  });
});

/* ───────────────────────────── GET /api/overview, Google stubbed ───────────────────────────── */

describe("GET /api/overview on the new basis", () => {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  const realFetch = globalThis.fetch;
  after(() => {
    globalThis.fetch = realFetch;
  });

  it("answers the same shape, with the hand-calculated totals and deltas", async () => {
    const store = await import("../store");
    const route = await import("@/app/api/overview/route");
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    const w = rangeWindows("28d");
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://searchconsole.googleapis.com/webmasters/v3/sites") {
        return Response.json({ siteEntry: [{ siteUrl: SITE, permissionLevel: "siteOwner" }] });
      }
      if (url.endsWith("/searchAnalytics/query")) {
        const body = JSON.parse(String(init?.body)) as { startDate: string; dimensions?: string[] };
        const cur = body.startDate === w.cur.startDate;
        const dims = (body.dimensions ?? []).join(",");
        asked.push(`${cur ? "cur" : "prev"}:${dims || "none"}`);
        const rows =
          dims === "query,page" ? (cur ? queryPage : []) :
          dims === "date" ? (cur ? daily : previousDaily) :
          dims === "" ? (cur ? [] : previousTotals) :
          dims === "country" ? [r(["usa"], 600, 20_000, 7)] :
          dims === "device" ? [r(["MOBILE"], 700, 25_000, 7.2)] : [];
        return Response.json({ rows });
      }
      return Response.json({ error: { code: 404, message: `not stubbed: ${url}` } }, { status: 404 });
    }) as typeof fetch;

    const res = await route.GET(new NextRequest(`http://127.0.0.1:7199/api/overview?property=${encodeURIComponent(SITE)}&range=28d&force=1`));
    assert.equal(res.status, 200);
    const json = (await res.json()) as Record<string, unknown> & { search: Record<string, number>; ga: { ok: boolean } };
    assert.deepEqual(asked.sort(), ["cur:country", "cur:date", "cur:device", "cur:query,page", "cur:searchAppearance", "prev:date", "prev:none"]);
    assert.deepEqual(Object.keys(json).sort(), ["buckets", "ga", "generatedAt", "property", "range", "search", "totalDelta"]);
    assert.deepEqual(Object.keys(json.search), ["clicks", "impressions", "ctr", "position", "deltaClicks", "deltaImpressions"]);
    assert.equal(json.search.clicks, 1000);
    assert.equal(json.search.impressions, 35_000);
    near(json.search.ctr, 1000 / 35_000, "ctr");
    near(json.search.position, 261_000 / 35_000, "position");
    near(json.search.deltaClicks, 25, "deltaClicks");
    near(json.search.deltaImpressions, 0, "deltaImpressions");
    assert.equal(json.ga.ok, false, "no Analytics scope on the test token: GA is not asked");
  });
});
