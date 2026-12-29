// The engine charts' arithmetic (engines/math.ts and waffleParts): shares and squares that always add up,
// stacking with missing values and empty days, round scales, the dumbbell's gap words and order, quadrants
// on their split lines and with reversed axes, and names placed without overlapping.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countQuadrants,
  dumbbellCounts,
  gapWords,
  largestRemainder,
  minorIndex,
  cornerChips,
  placeLabels,
  quadrantOf,
  runsOf,
  runsOfValues,
  scaleFor,
  shareLine,
  shareSplit,
  sortDumbbell,
  stackDays,
  valueAt,
} from "../math";
import { waffleParts } from "../Waffle";

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
/** Shares in tenths of a percent, so floating point can't hide a miss. */
const tenths = (xs: number[]) => Math.round(sum(xs) * 10);

describe("largestRemainder", () => {
  it("always hands out exactly the total, for awkward splits", () => {
    for (const values of [[1, 1, 1], [0.4, 99.6], [1, 2], [5, 5, 5, 5, 5, 5, 5], [1e-9, 1], [99.95, 0.05], [7, 13, 29, 51], [2, 2, 2, 2, 2, 2]]) {
      for (const total of [100, 21, 7, 1000]) assert.equal(sum(largestRemainder(values, total)), total, `${values} into ${total}`);
    }
  });
  it("gives the extra to the largest remainder, then the bigger value, then the earlier one", () => {
    assert.deepEqual(largestRemainder([1, 1, 1], 100), [34, 33, 33]);
    assert.deepEqual(largestRemainder([0.4, 99.6], 100), [0, 100]);
    assert.deepEqual(largestRemainder([0.6, 99.4], 100), [1, 99]);
    assert.deepEqual(largestRemainder([1, 2], 10), [3, 7]);
  });
  it("gives nothing to missing, negative or zero values, and nothing at all when nothing has a value", () => {
    assert.deepEqual(largestRemainder([null, 3, -2, undefined, NaN, 1], 4), [0, 3, 0, 0, 0, 1]);
    assert.deepEqual(largestRemainder([0, 0], 100), [0, 0]);
    assert.deepEqual(largestRemainder([], 100), []);
  });
});

describe("shareSplit", () => {
  it("adds up to exactly 100%", () => {
    assert.deepEqual(shareSplit([1, 1, 1]), [33.4, 33.3, 33.3]);
    assert.deepEqual(shareSplit([0.4, 99.6]), [0.4, 99.6]);
    for (const values of [[1, 1, 1], [3, 7, 11, 13, 17], [1, 999999], [2, 3]]) assert.equal(tenths(shareSplit(values)), 1000);
    assert.equal(Math.round(sum(shareSplit([1, 1, 1], 0))), 100);
  });
});

describe("stackDays", () => {
  const points = [
    { date: "2026-11-01", google: 90, bing: 10 },
    { date: "2026-11-02", google: 0, bing: 0 },
    { date: "2026-11-03", google: 5 },
    { date: "2026-11-04" },
    { date: "2026-11-05", google: "12", bing: -3 },
  ];
  const share = stackDays(points, ["google", "bing"]);

  it("stacks each day's shares from the bottom, ending at 1", () => {
    assert.deepEqual(share[0].values, [90, 10]);
    assert.deepEqual(share[0].shares, [90, 10]);
    assert.ok(Math.abs(share[0].tops[0] - 0.9) < 1e-9 && Math.abs(share[0].tops[1] - 1) < 1e-9);
  });
  it("leaves a day with a total of 0 as a gap, with no NaN anywhere", () => {
    assert.equal(share[1].empty, true);
    assert.deepEqual(share[1].shares, []);
    assert.deepEqual(share[1].tops, [0, 0]);
    assert.ok(share.every((d) => d.tops.every(Number.isFinite)));
  });
  it("counts a missing value as none, and says it's missing", () => {
    assert.deepEqual(share[2].values, [5, null]);
    assert.deepEqual(share[2].shares, [100, 0]);
    assert.equal(share[2].empty, false);
    assert.equal(share[3].empty, true);
    assert.deepEqual(share[4].values, [12, 0], "a number in text is read; a negative counts as 0");
  });
  it("stacks raw values when absolute, where a total of 0 is a real 0 but a day with no values is still a gap", () => {
    const raw = stackDays(points, ["google", "bing"], true);
    assert.deepEqual(raw[0].tops, [90, 100]);
    assert.equal(raw[1].empty, false);
    assert.equal(raw[3].empty, true);
  });
  it("finds the runs of days to draw", () => {
    assert.deepEqual(runsOf(share), [[0, 0], [2, 2], [4, 4]]);
    assert.deepEqual(runsOf(stackDays(points, ["google", "bing"], true)), [[0, 2], [4, 4]]);
    assert.deepEqual(runsOf([]), []);
  });
});

describe("scaleFor", () => {
  it("runs from where it's told to a round number past the largest value", () => {
    assert.deepEqual(scaleFor([47], 0), { lo: 0, hi: 60, ticks: [0, 20, 40, 60] });
    const positions = scaleFor([3, 47], 1);
    assert.equal(positions.lo, 1);
    assert.ok(positions.hi >= 47);
    assert.equal(positions.ticks[0], 1);
    assert.deepEqual(scaleFor([], 0).ticks, [0, 0.25, 0.5, 0.75, 1]);
    assert.ok(scaleFor([0.3], 0).ticks.every((t) => String(t).length < 6), "no floating point tails");
  });
});

describe("the dumbbell's words and order", () => {
  const names = { a: "Google", b: "Bing" };
  it("says the gap in words", () => {
    assert.equal(gapWords(6, 3, { ...names, lowerIsBetter: true }), "Bing 3 places better");
    assert.equal(gapWords(2, 3, { ...names, lowerIsBetter: true }), "Google 1 place better");
    assert.equal(gapWords(2.25, 4.5, { ...names, lowerIsBetter: true }), "Google 2.3 places better");
    assert.equal(gapWords(120, 20, names), "Google 100 higher");
    assert.equal(gapWords(120, 20, { ...names, unit: ["click", "clicks"] }), "Google 100 clicks more");
    assert.equal(gapWords(4, 4, { ...names, lowerIsBetter: true }), "The same on both");
    assert.equal(gapWords(4.01, 4.02, { ...names, lowerIsBetter: true }), "The same on both", "a gap smaller than the numbers show");
  });
  it("says why a value is missing", () => {
    const missing = (name: string) => `not in ${name}'s top queries`;
    assert.equal(gapWords(3, null, { ...names, missing }), "not in Bing's top queries");
    assert.equal(gapWords(null, 3, { ...names, missing }), "not in Google's top queries");
    assert.equal(gapWords(null, 3, names), "not in Google's data");
    assert.equal(gapWords(null, null, names), "No value on either");
  });

  const rows = [
    { label: "a", google: 3, bing: 4 },
    { label: "b", google: 10, bing: 2 },
    { label: "c", google: 5 },
    { label: "d" },
    { label: "e", google: 1, bing: 9 },
    { label: "f", bing: 1 },
  ];
  const order = (sort: "gap" | "a" | "b" | "none", lower = true) => sortDumbbell(rows, sort, "google", "bing", lower).map((r) => r.label).join("");
  it("sorts by gap, by either side, or not at all", () => {
    assert.equal(order("gap"), "beafcd", "biggest gaps, then one value (best first), then none");
    assert.equal(order("a"), "eacbdf", "Google's best first, missing last");
    assert.equal(order("b"), "fbaecd");
    assert.equal(order("a", false), "bcaedf", "higher first when higher is better");
    assert.equal(order("none"), "abcdef");
  });
  it("counts who's ahead", () => {
    assert.deepEqual(dumbbellCounts(rows, "google", "bing", true), { a: 2, b: 1, level: 0, onlyA: 1, onlyB: 1, neither: 1 });
    assert.equal(valueAt({ v: null }, "v"), null);
  });
});

describe("quadrants", () => {
  const plain = { xSplit: 10, ySplit: 10 };
  const positions = { xSplit: 10, ySplit: 10, xReversed: true, yReversed: true };
  it("puts each point in its corner as drawn", () => {
    assert.equal(quadrantOf({ x: 20, y: 20 }, plain), "topRight");
    assert.equal(quadrantOf({ x: 2, y: 20 }, plain), "topLeft");
    assert.equal(quadrantOf({ x: 20, y: 2 }, plain), "bottomRight");
    assert.equal(quadrantOf({ x: 2, y: 2 }, plain), "bottomLeft");
  });
  it("counts a point on a split line with the right or top side", () => {
    assert.equal(quadrantOf({ x: 10, y: 10 }, plain), "topRight");
    assert.equal(quadrantOf({ x: 10, y: 3 }, plain), "bottomRight");
    assert.equal(quadrantOf({ x: 3, y: 10 }, plain), "topLeft");
  });
  it("flips with reversed axes, where lower is right and up", () => {
    assert.equal(quadrantOf({ x: 2, y: 3 }, positions), "topRight", "good on both");
    assert.equal(quadrantOf({ x: 30, y: 3 }, positions), "topLeft");
    assert.equal(quadrantOf({ x: 2, y: 30 }, positions), "bottomRight");
    assert.equal(quadrantOf({ x: 30, y: 30 }, positions), "bottomLeft");
    assert.equal(quadrantOf({ x: 10, y: 10 }, positions), "topRight", "position 10 is still page 1");
    assert.equal(quadrantOf({ x: 10.1, y: 10 }, positions), "topLeft");
  });
  it("counts every corner, and skips points that aren't numbers", () => {
    const pts = [{ x: 1, y: 1 }, { x: 10, y: 10 }, { x: 50, y: 2 }, { x: 2, y: 50 }, { x: 40, y: 40 }, { x: NaN, y: 1 }];
    assert.deepEqual(countQuadrants(pts, positions), { topRight: 2, topLeft: 1, bottomRight: 1, bottomLeft: 1 });
    assert.deepEqual(countQuadrants([], positions), { topRight: 0, topLeft: 0, bottomRight: 0, bottomLeft: 0 });
  });
});

describe("placeLabels", () => {
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  it("places names inside the plot, clear of the dots, the blocked corners and each other", () => {
    // A tight cluster, so names have to move around each other.
    const asks = Array.from({ length: 10 }, (_, i) => ({ x: 200 + (i % 4) * 9, y: 120 + Math.floor(i / 4) * 9, r: 5, w: 60, h: 14 }));
    const blocked = [{ x: 0, y: 0, w: 120, h: 16 }];
    const placed = placeLabels(asks, 400, 260, blocked);
    const boxes = placed.filter((b) => b !== null);
    assert.ok(boxes.length >= 6, `only ${boxes.length} placed`);
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= 400 && a.y + a.h <= 260);
      assert.ok(!overlap(a, blocked[0]));
      for (const dot of asks) assert.ok(!overlap(a, { x: dot.x - dot.r, y: dot.y - dot.r, w: 2 * dot.r, h: 2 * dot.r }));
      for (const b of boxes.slice(i + 1)) assert.ok(!overlap(a, b));
    }
  });
  it("leaves a name out when there's no room, rather than overlap", () => {
    assert.deepEqual(placeLabels([{ x: 10, y: 10, r: 5, w: 300, h: 14 }], 100, 30), [null]);
  });
});

describe("cornerChips", () => {
  const texts = { topLeft: "Better on Bing · 3", topRight: "Strong on both · 98", bottomLeft: "Weak on both · 98", bottomRight: "Better on Google · 12" };
  it("keeps every chip inside the plot, away from its edges, in its own corner", () => {
    for (const [w, h] of [[600, 260], [240, 200], [120, 60]]) {
      const chips = cornerChips(texts, w, h);
      for (const [k, b] of Object.entries(chips)) {
        assert.ok(b.x >= 6 && b.y >= 6 && b.x + b.w <= w - 6 + 1e-9 && b.y + b.h <= h - 6 + 1e-9, `${k} at ${w}x${h}`);
        assert.ok(b.w <= w / 2 - 12 + 1e-9, "no wider than half the plot");
      }
      assert.ok(chips.topRight.x >= chips.topLeft.x + chips.topLeft.w, "the two top chips never meet");
      assert.ok(chips.bottomLeft.y >= chips.topLeft.y + chips.topLeft.h || h < 2 * 26, "the top and bottom chips never meet");
    }
  });
  it("keeps the points' names off the chips, even with a crowded corner", () => {
    const chips = cornerChips(texts, 600, 260);
    const asks = Array.from({ length: 30 }, (_, i) => ({ x: 560 + (i % 5) * 7, y: 10 + Math.floor(i / 5) * 7, r: 4, w: 50, h: 14 }));
    const placed = placeLabels(asks, 600, 260, Object.values(chips));
    for (const box of placed) {
      if (!box) continue;
      for (const chip of Object.values(chips)) assert.ok(!(box.x < chip.x + chip.w && box.x + box.w > chip.x && box.y < chip.y + chip.h && box.y + box.h > chip.y));
    }
  });
});

describe("waffleParts", () => {
  const cells = (parts: { cells: number }[]) => parts.map((p) => p.cells);
  it("fills the grid exactly for awkward splits", () => {
    assert.deepEqual(cells(waffleParts([{ label: "a", value: 1 }, { label: "b", value: 1 }, { label: "c", value: 1 }])), [34, 33, 33]);
    assert.deepEqual(cells(waffleParts([{ label: "a", value: 0.4 }, { label: "b", value: 99.6 }])), [0, 100]);
    for (const n of [100, 21, 50]) {
      const parts = waffleParts([{ label: "a", value: 3 }, { label: "b", value: 7 }, { label: "c", value: 11 }], n);
      assert.equal(sum(cells(parts)), n);
      assert.equal(tenths(parts.map((p) => p.share)), 1000);
    }
  });
  it("gives the first five their colours in order and puts the rest under Other, in var(--ref)", () => {
    const items = ["a", "b", "c", "d", "e", "f", "g"].map((label, i) => ({ label, value: 10 + i }));
    const parts = waffleParts(items);
    assert.deepEqual(parts.map((p) => p.color), ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--ref)"]);
    assert.equal(parts[5].label, "Other (2)");
    assert.equal(parts[5].value, 31);
    assert.equal(sum(cells(parts)), 100);
  });
  it("keeps a colour it's given, so a category keeps it when others are left out", () => {
    const parts = waffleParts([{ label: "Bing", value: 1, color: "var(--s2)" }]);
    assert.equal(parts[0].color, "var(--s2)");
    assert.deepEqual(cells(parts), [100]);
  });
  it("draws nothing when nothing has a value", () => {
    assert.deepEqual(cells(waffleParts([{ label: "a", value: 0 }])), [0]);
    assert.deepEqual(waffleParts([]), []);
  });
});

describe("minorIndex, shareLine and runsOfValues", () => {
  it("follows the series with the smallest total (ties: the later one)", () => {
    assert.equal(minorIndex([18420, 1316]), 1);
    assert.equal(minorIndex([120, 900]), 0);
    assert.equal(minorIndex([5, 5]), 1);
    assert.equal(minorIndex([0, 0, 0]), 2);
    assert.equal(minorIndex([]), 0);
  });
  it("gives a share only for days both engines have and something happened", () => {
    const points: { date: string; google: number; bing?: number }[] = [
      { date: "2026-11-01", google: 90, bing: 10 },
      { date: "2026-11-02", google: 80 },
      { date: "2026-11-03", google: 0, bing: 0 },
      { date: "2026-11-04", google: 0, bing: 5 },
    ];
    const days = stackDays(points, ["google", "bing"], true);
    assert.deepEqual(shareLine(days, 1), [10, null, null, 100]);
    assert.deepEqual(shareLine(days, 0), [90, null, null, 0]);
  });
  it("finds the unbroken runs of values", () => {
    assert.deepEqual(runsOfValues([1, 2, null, 3, null, null, 4, 5]), [[0, 1], [3, 3], [6, 7]]);
    assert.deepEqual(runsOfValues([null, null]), []);
    assert.deepEqual(runsOfValues([0, 0]), [[0, 1]], "0 is a value, not a gap");
  });
});
