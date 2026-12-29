// Search performance: the table's ranking bands match the ones the report counts with, the
// calendar starts on the right weekday, the opportunities map stays inside its box, and nothing on
// the page links to the SERP Analyzer with a keyword, because that page starts a paid search.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { bandOf, calendarDays, dayCtr, dayName, opportunityMap, placeLabels, roundUp } from "../performance";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const query = (over = {}) => ({ query: "q", clicks: 10, impressions: 100, position: 5, page: "https://example.com/", ...over });

describe("ranking bands", () => {
  it("split where lib/gsc/reports.ts splits them", () => {
    const src = readFileSync(path.join(root, "lib/gsc/reports.ts"), "utf8");
    const conditions = [...src.matchAll(/label: "([^"]+)", count: queries\.filter\(\(q\) => ([^)]+)\)/g)].map((m) => m[2]);
    assert.equal(conditions.length, 4, "the report still counts four bands");
    const tests = conditions.map((c) => new Function("q", `return ${c}`) as (q: { position: number }) => boolean);
    for (const position of [1, 2.9, 3, 3.01, 4, 10, 10.1, 20, 20.1, 87]) {
      assert.equal(bandOf(position), tests.findIndex((t) => t({ position })), `position ${position}`);
    }
  });
});

describe("the calendar", () => {
  it("puts the first day under its weekday and shades from the quietest to the busiest", () => {
    const days = calendarDays([
      { date: "2026-11-01", clicks: 100, impressions: 1 },
      { date: "2026-11-02", clicks: 150, impressions: 1 },
      { date: "2026-11-03", clicks: 200, impressions: 1 },
    ]);
    assert.deepEqual(days.map((d) => d.column), [0, 1, 2], "1 November 2026 is a Sunday");
    assert.deepEqual(days.map((d) => d.level), [0, 2, 4]);
    const flat = calendarDays([{ date: "2026-11-04", clicks: 0, impressions: 0 }, { date: "2026-11-05", clicks: 0, impressions: 0 }]);
    assert.deepEqual(flat.map((d) => d.level), [2, 2], "no NaN when every day is the same");
  });

  it("reads days as calendar days, and a day nobody saw has no CTR", () => {
    assert.equal(dayName("2026-11-28"), "28 Nov");
    assert.match(dayName("2026-11-28", true), /^Sat,? 28 Nov 2026$/);
    assert.equal(dayName("not a day"), "not a day");
    assert.equal(dayCtr({ clicks: 0, impressions: 0 }), null);
  });
});

describe("the opportunities map", () => {
  it("keeps every bubble inside, with position 1 on the left and the most seen at the top", () => {
    const { bubbles, lastPosition, top } = opportunityMap([
      query({ position: 0.4, impressions: 0, clicks: 0 }),
      query({ position: 64.2, impressions: 31900, clicks: 1284 }),
    ]);
    assert.equal(lastPosition, 65);
    assert.equal(top, 50000);
    for (const b of bubbles) assert.ok(b.x >= 0 && b.x <= 100 && b.y >= 0 && b.y <= 100 && b.size >= 12 && b.size <= 40, JSON.stringify(b));
    assert.equal(bubbles[0].x, 0);
    assert.ok(bubbles[1].y < bubbles[0].y);
  });

  it("never lets a name cover another query, and leaves out one that can't fit", () => {
    const { bubbles } = opportunityMap([
      query({ query: "the most seen", position: 5, impressions: 9000, clicks: 50 }),
      query({ query: "right beside it", position: 5.6, impressions: 8900, clicks: 50 }),
      query({ query: "at the far edge", position: 12, impressions: 4000 }),
      query({ query: "a name much too long to fit anywhere on a map this narrow ".repeat(2), position: 8, impressions: 100 }),
    ]);
    const sides = placeLabels(bubbles, 560, 300, 24);
    assert.equal(sides[0], "left", "its right side is taken by the next bubble");
    assert.equal(sides[2], "left", "there's no room on the right of the edge");
    assert.equal(sides[3], null);
    const same = opportunityMap(Array.from({ length: 10 }, (_, i) => query({ query: `query ${i}`, position: 3, impressions: 500 }))).bubbles;
    const around = placeLabels(same, 560, 300, 24).filter((side) => side !== null);
    assert.ok(around.length > 0 && around.length <= 4, `ten in one spot: ${around.length} names`);
    assert.equal(new Set(around).size, around.length, "each on a side of its own, so none is on top of another");
  });

  it("copes with no queries, and rounds its scale up", () => {
    assert.deepEqual(opportunityMap([]).bubbles, []);
    assert.deepEqual([0, 1, 9, 31900, 250].map(roundUp), [1, 1, 10, 50000, 250]);
  });
});

describe("money", () => {
  it("nothing in the dashboard links to a page that starts a paid run from its address", () => {
    const dir = path.join(root, "components/dashboard");
    for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f))) {
      const src = readFileSync(path.join(dir, file), "utf8");
      assert.ok(!/\/seo\/(serp-analyzer|domain|backlinks)\?/.test(src), `${file} links to a paid run`);
    }
  });
});
