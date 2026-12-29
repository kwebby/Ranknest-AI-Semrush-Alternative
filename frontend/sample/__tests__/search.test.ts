import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDaily, normalizeQueryPage } from "@/lib/gsc/normalize";
import { rangeWindows } from "@/lib/gsc/ranges";
import { buildMetrics, buildReport } from "@/lib/gsc/reports";
import { MOVES, SearchError, pacificHour, searchAnalytics, spread, type SearchRequest } from "../search";
import { pagesOf, urlOf } from "../site";
import { CLICKS_NOW, PROPERTIES, QUERIES, TOTALS, WINDOW_END_BACK, day, iso } from "../world";

const MAIN = "sc-domain:example.com", now = new Date(), windows = rangeWindows("28d");
const ask = (req: SearchRequest, site = MAIN, at = now) => searchAnalytics(site, { rowLimit: 25000, ...req }, at).rows ?? [];
const sum = (rows: { clicks: number; impressions: number }[]) => [rows.reduce((s, r) => s + r.clicks, 0), rows.reduce((s, r) => s + r.impressions, 0)];
const near = (a: number, b: number, by: number, what: string) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not within ${by} of ${b}`);

test("spread adds up exactly, within its limits", () => {
  assert.deepEqual(spread(10, [1, 1, 1]), [4, 3, 3]);
  assert.deepEqual(spread(5, [1, 1], [1, 9]), [1, 4]);
  assert.deepEqual(spread(9, [1, 1], [2, 2]), [2, 2]);
  assert.deepEqual(spread(0, [3, 1]), [0, 0]);
});

test("the app's own 28-day period matches world.ts, and so does the one before", () => {
  assert.equal(windows.cur.endDate, iso(day(WINDOW_END_BACK)));
  for (const [w, t] of [[windows.cur, TOTALS.now], [windows.prev, TOTALS.before]] as const) {
    const [row] = ask({ ...w });
    assert.deepEqual([row.clicks, row.impressions], [t.clicks, t.impressions]);
    near(row.position, t.position, 0.001, "position");
  }
});

test("every way of grouping adds up to the same totals", () => {
  for (const dimension of ["date", "page", "country", "device"]) assert.deepEqual(sum(ask({ ...windows.cur, dimensions: [dimension] })), [TOTALS.now.clicks, TOTALS.now.impressions], dimension);
  for (const pair of [["date", "country"], ["device", "page"], ["country", "device"], ["page", "country", "date"]]) {
    const rows = ask({ ...windows.cur, dimensions: pair, rowLimit: 25000 });
    if (rows.length < 25000) assert.deepEqual(sum(rows), [TOTALS.now.clicks, TOTALS.now.impressions], pair.join());
    assert.equal(rows[0].keys?.length, pair.length);
  }
  const keys = ask({ ...windows.cur, dimensions: ["country", "page", "device"] })[0].keys!;
  assert.match(keys[0], /^[a-z]{3}$/); assert.match(keys[1], /^https:/); assert.match(keys[2], /^[A-Z]+$/);
});

test("the reports come out exactly", () => {
  const current = normalizeQueryPage(ask({ ...windows.cur, dimensions: ["query", "page"] })), previous = normalizeQueryPage(ask({ ...windows.prev, dimensions: ["query", "page"] }));
  const dataset = { current, previous, daily: normalizeDaily(ask({ ...windows.cur, dimensions: ["date"] })), windowDays: 28 };
  assert.deepEqual(buildMetrics(dataset).positionBuckets.map((b) => b.count), [214, 486, 652, 1128]);
  for (const q of QUERIES) {
    const rows = current.filter((r) => r.query === q.q), before = previous.filter((r) => r.query === q.q);
    assert.deepEqual(sum(rows), [q.clicks, q.impressions], q.q);
    assert.equal(sum(before)[0], q.before.clicks, q.q);
    near(rows.reduce((s, r) => s + r.position * r.impressions, 0) / q.impressions, q.position, 0.051, `${q.q} position`);
  }
  const report = (type: Parameters<typeof buildReport>[0]) => buildReport(type, dataset);
  const strikers = report("strikers"), clicks = report("get-more-clicks"), trends = report("search-trends"), same = report("cannibalization"), higher = report("rank-higher");
  assert.ok(strikers.type === "strikers" && strikers.items.length === 264 && strikers.totals.uplift === 34369);
  assert.ok(clicks.type === "get-more-clicks" && clicks.items.length === 333 && clicks.totals.uplift === 6299);
  assert.ok(same.type === "cannibalization" && same.groups.length === 12);
  assert.ok(higher.type === "rank-higher" && higher.items.length === 1762 && higher.items.reduce((s, i) => s + i.impressions, 0) === 272703);
  assert.ok(trends.type === "search-trends");
  assert.deepEqual([trends.declining.length, trends.upward.length], [MOVES.down, MOVES.up]);
  assert.equal(trends.declining.reduce((s, r) => s + r.prevClicks - r.currentClicks, 0), MOVES.lost);
  assert.equal(trends.upward.reduce((s, r) => s + r.currentClicks - r.prevClicks, 0), MOVES.gained);
  assert.equal(trends.declining[0].query, "camping hammock");
});

test("each page with searches has a query of its own", () => {
  const seen = new Set(ask({ ...windows.cur, dimensions: ["query", "page"] }).map((r) => r.keys![1]));
  const want = pagesOf("example.com").filter((p) => p.reason === "live" || p.reason === "extra").map(urlOf);
  assert.equal(want.length, 285);
  assert.deepEqual([...seen].sort(), [...want].sort());
});

test("a new page is new: nothing in the period before", () => {
  const page = "https://example.com/guides/winter-tents", filter = [{ filters: [{ dimension: "page", operator: "equals", expression: page }] }];
  assert.deepEqual(sum(ask({ ...windows.cur, dimensionFilterGroups: filter })), [64, 2860]);
  assert.equal(ask({ ...windows.prev, dimensionFilterGroups: filter }).length, 0);
});

test("filters: equals, contains, regular expressions and their opposites", () => {
  const f = (dimension: string, operator: string, expression: string, dimensions = ["query"]) => ask({ ...windows.cur, dimensions, dimensionFilterGroups: [{ groupType: "and", filters: [{ dimension, operator, expression }] }] });
  assert.deepEqual(f("query", "equals", "ultralight backpack").map((r) => [r.clicks, r.impressions]), [[748, 27610]]);
  const tents = f("query", "contains", "TENT"), rest = f("query", "notContains", "tent");
  assert.ok(tents.length > 100 && tents.every((r) => r.keys![0].includes("tent")));
  assert.equal(tents.length + rest.length, 2480);
  assert.deepEqual(f("query", "includingRegex", "^(ultralight backpack|best camping stove)$").map((r) => r.keys![0]).sort(), ["best camping stove", "ultralight backpack"]);
  assert.equal(f("query", "excludingRegex", "tent").length, rest.length);
  assert.deepEqual(sum(f("country", "equals", "usa", ["device"])), [8912, 289400]);
  assert.deepEqual(sum(f("device", "equals", "MOBILE", ["country"])), [10684, 398600]);
  assert.throws(() => f("query", "includingRegex", "("), SearchError);
  assert.throws(() => f("query", "startsWith", "a"), SearchError);
});

test("paging gives every row once", () => {
  const all = ask({ ...windows.cur, dimensions: ["query"] }).map((r) => r.keys![0]), paged: string[] = [];
  for (let startRow = 0; ; startRow += 700) {
    const rows = ask({ ...windows.cur, dimensions: ["query"], rowLimit: 700, startRow });
    paged.push(...rows.map((r) => r.keys![0]));
    if (rows.length < 700) break;
  }
  assert.deepEqual(paged, all);
  assert.equal(new Set(all).size, 2480);
});

test("final, fresh and hourly data", () => {
  const span = { startDate: iso(day(6)), endDate: iso(day(0)), dimensions: ["date"] };
  assert.equal(ask(span).at(-1)!.keys![0], iso(day(2)));
  const fresh = searchAnalytics(MAIN, { ...span, dataState: "all" }, now);
  assert.equal(fresh.rows!.at(-1)!.keys![0], iso(day(1)));
  assert.equal(fresh.metadata?.firstIncompleteDate, iso(day(1)));
  assert.throws(() => ask({ ...span, dimensions: ["HOUR"] }), SearchError);

  // A whole Pacific day's hours add up to that day, and hours only run up to about now.
  const full = pacificHour(new Date(now.getTime() - 3 * 86_400_000)).date;
  const hours = ask({ startDate: full, endDate: full, dimensions: ["HOUR"], dataState: "HOURLY_ALL" });
  assert.equal(hours.length, 24);
  assert.match(hours[0].keys![0], /^\d{4}-\d{2}-\d{2}T00:00:00-0[78]:00$/);
  assert.deepEqual(sum(hours), sum(ask({ startDate: full, endDate: full, dataState: "all" })));
  const recent = searchAnalytics(MAIN, { startDate: pacificHour(new Date(now.getTime() - 2 * 86_400_000)).date, endDate: pacificHour(now).date, dimensions: ["HOUR"], dataState: "HOURLY_ALL" }, now);
  assert.ok(Date.parse(recent.rows!.at(-1)!.keys![0]) < now.getTime());
  assert.ok(recent.metadata?.firstIncompleteHour && Date.parse(recent.metadata.firstIncompleteHour) < now.getTime());
});

test("hours on the days the clocks change", () => {
  for (const [date, count] of [["2026-11-01", 25], ["2026-03-08", 23]] as const) {
    const at = new Date(Date.parse(`${date}T12:00:00Z`) + 4 * 86_400_000);
    assert.equal(ask({ startDate: date, endDate: date, dimensions: ["HOUR"], dataState: "hourly_all" }, MAIN, at).length, count, date);
  }
});

test("16 months of history, and nothing before that", () => {
  const long = rangeWindows("480d");
  const days = ask({ ...long.cur, dimensions: ["date"] });
  assert.equal(days.length, 480);
  assert.equal(new Set(days.map((d) => d.keys![0])).size, 480);
  assert.equal(ask({ ...long.prev, dimensions: ["date"] }).length, 5);
  const [year] = ask({ startDate: iso(day(500)), endDate: iso(day(400)) });
  assert.ok(year.clicks < TOTALS.now.clicks * 4, "traffic has grown");
});

test("it's the same every time, and moves with the date", () => {
  const later = new Date(Date.UTC(2027, 1, 17, 9)), end = iso(day(WINDOW_END_BACK, later)), start = iso(day(WINDOW_END_BACK + 27, later));
  const first = ask({ startDate: start, endDate: end, dimensions: ["date"] }, MAIN, later);
  assert.deepEqual(sum(first), [TOTALS.now.clicks, TOTALS.now.impressions]);
  assert.deepEqual(first.map((r) => r.clicks).sort(), [...CLICKS_NOW].sort());
  // Weekends stay quieter than the days around them.
  const weekend = first.filter((r) => [0, 6].includes(new Date(`${r.keys![0]}T00:00:00Z`).getUTCDay()));
  assert.ok(sum(weekend)[0] / weekend.length < sum(first)[0] / first.length);
  ask({ startDate: iso(day(9)), endDate: iso(day(5)) });
  assert.deepEqual(ask({ startDate: start, endDate: end, dimensions: ["date"] }, MAIN, later), first);
});

test("the shop and the blog are their share of the main property", () => {
  for (const p of PROPERTIES.slice(1)) {
    for (const [w, t] of [[windows.cur, TOTALS.now], [windows.prev, TOTALS.before]] as const) {
      assert.deepEqual(sum(ask({ ...w }, p.siteUrl)), [Math.round(t.clicks * p.share), Math.round(t.impressions * p.share)], p.siteUrl);
      assert.deepEqual(sum(ask({ ...w, dimensions: ["page"] }, p.siteUrl)), [Math.round(t.clicks * p.share), Math.round(t.impressions * p.share)]);
    }
    assert.ok(ask({ ...windows.cur, dimensions: ["query"] }, p.siteUrl).length > 250);
    assert.ok(ask({ ...windows.cur, dimensions: ["page"] }, p.siteUrl).every((r) => r.keys![0].startsWith(p.siteUrl)));
  }
});

test("other search types, search appearance and bad requests", () => {
  for (const type of ["image", "video", "news", "discover", "googleNews"]) {
    const [all] = ask({ ...windows.cur, type });
    assert.ok(all.clicks > 0 && all.impressions < TOTALS.now.impressions, type);
    assert.deepEqual(sum(ask({ ...windows.cur, type, dimensions: ["page"] })), [all.clicks, all.impressions], type);
  }
  assert.throws(() => ask({ ...windows.cur, type: "discover", dimensions: ["query"] }), SearchError);
  assert.deepEqual(ask({ ...windows.cur, dimensions: ["searchAppearance"] }).map((r) => [r.keys![0], r.clicks]), [["PRODUCT_SNIPPETS", 1942], ["REVIEW_SNIPPET", 1318], ["VIDEO", 486], ["TRANSLATED_RESULT", 74]]);
  for (const bad of [{ startDate: "2026-13-40", endDate: "2026-11-01" }, { startDate: "2026-11-02", endDate: "2026-11-01" }, { ...windows.cur, dimensions: ["city"] }, { ...windows.cur, rowLimit: 30000 }, { ...windows.cur, type: "maps" }]) assert.throws(() => ask(bad), SearchError);
});
