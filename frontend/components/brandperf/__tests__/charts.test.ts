// Brand Performance's charts: where the bubbles and their labels go (scatter.ts), the share ring's
// slices, the saved reports' numbers and which of them can be compared (model.ts), and their scales.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HistoryItem } from "@/components/history/HistoryModal";
import type { BrandPerfCompetitor } from "@/lib/geo/types";
import { scoreBand, shareSlices } from "../charts";
import { trendAxis } from "../SavedReports";
import { comparable, readSaved } from "../model";
import { layoutScatter, sentimentAxis, type ScatterPoint } from "../scatter";

const measure = (text: string, size: number) => text.length * size * 0.55;
const point = (brand: string, sov: number, sentiment: number, mentions: number, isYou = false): ScatterPoint & BrandPerfCompetitor => ({ brand, sov, sentiment, mentions, isYou });
const SETS = [
  [point("Example Outdoors", 39.2, 75, 127, true), point("trailreview.example", 33.6, 72, 109), point("peakgear.example", 27.2, 64, 88)],
  [point("example", 29, 88, 2143, true), point("BrightSpecs", 18, 74, 1330), point("Lumeno Optical", 16, 81, 1180), point("ClearFrames", 12, 69, 890), point("Lensmark", 9, 72, 660)],
  [point("Only", 100, 100, 5, true)],
  [point("None", 0, 0, 0, true)],
  // Five in the same place: most labels can't fit.
  ["A", "B", "C", "D", "E"].map((n, i) => point(`A very long brand name called ${n}`, 20, 70, 100 + i, i === 4)),
];

describe("the share and sentiment chart", () => {
  it("keeps every bubble inside, and no label over a bubble, another label or the edge", () => {
    for (const points of SETS)
      for (const [w, h] of [[846, 280], [690, 280], [400, 200]]) {
        const chart = layoutScatter(points, w, h, measure, (b) => b.includes("."))!;
        assert.equal(chart.spots.length, points.length);
        const { plot } = chart;
        const labels = chart.spots.flatMap((s) => (s.label ? [s.label] : []));
        for (const s of chart.spots) assert.ok(s.x - s.r >= plot.x && s.x + s.r <= plot.x + plot.w && s.y - s.r >= plot.y && s.y + s.r <= plot.y + plot.h, s.point.brand);
        for (const l of labels) {
          assert.ok(l.x >= plot.x && l.x + l.w <= plot.x + plot.w && l.y >= plot.y && l.y + l.h <= plot.y + plot.h);
          for (const s of chart.spots) {
            const dx = Math.max(l.x - s.x, 0, s.x - (l.x + l.w));
            const dy = Math.max(l.y - s.y, 0, s.y - (l.y + l.h));
            assert.ok(Math.hypot(dx, dy) >= s.r, "a label covers a bubble");
          }
          for (const other of labels) if (other !== l) assert.ok(l.x >= other.x + other.w || other.x >= l.x + l.w || l.y >= other.y + other.h || other.y >= l.y + l.h, "two labels overlap");
        }
      }
  });

  it("labels every brand when there's room, yours first when there isn't", () => {
    for (const points of SETS.slice(0, 3)) assert.ok(layoutScatter(points, 846, 280, measure, () => true)!.spots.every((s) => s.label), points[0].brand);
    const crowded = layoutScatter(SETS[4], 400, 200, measure, () => false)!.spots;
    assert.ok(crowded.some((s) => !s.label), "some are left out rather than cut");
    assert.ok(crowded.find((s) => s.point.isYou)!.label);
  });

  it("keeps where leaders begin: halfway along the share axis, and a sentiment of 50", () => {
    const from = (points: ScatterPoint[]) => layoutScatter(points, 800, 280, measure, () => false)!.leadersFrom;
    assert.deepEqual([from(SETS[0]), from(SETS[1]), from(SETS[2]), from(SETS[3])], [20, 15, 50, 10]);
    const low = layoutScatter([point("a", 5, 30, 1, true)], 800, 280, measure, () => false)!;
    assert.ok(low.low < 50 && low.leaders.bottom < low.plot.y + low.plot.h, "below 50 isn't in the leaders' area");
  });

  it("starts the sentiment axis at a round number, with at least 30 points on it", () => {
    assert.deepEqual(sentimentAxis([75, 72, 64]), { low: 50, high: 80, step: 10 });
    assert.deepEqual(sentimentAxis([100]), { low: 70, high: 100, step: 10 });
    assert.deepEqual(sentimentAxis([0]), { low: 0, high: 30, step: 10 });
    assert.deepEqual(sentimentAxis([5, 95]), { low: 0, high: 100, step: 25 });
    for (let a = 0; a <= 100; a += 5) for (let b = a; b <= 100; b += 5) {
      const axis = sentimentAxis([a, b]);
      assert.ok(axis.low <= a && axis.high >= b && axis.low >= 0 && axis.high <= 100 && (axis.high - axis.low) % axis.step === 0, `${a} ${b}`);
    }
  });

  it("draws nothing without room or brands", () => {
    assert.equal(layoutScatter([], 800, 280, measure, () => false), null);
    assert.equal(layoutScatter(SETS[0], 0, 0, measure, () => false), null);
  });
});

describe("the share ring", () => {
  it("has at most five brands, always with yours, and the rest together", () => {
    const eight = Array.from({ length: 8 }, (_, i) => point(`Brand ${i}`, 20 - 2 * i, 70, 10, i === 7));
    const slices = shareSlices(eight);
    assert.deepEqual(slices.map((s) => s.label), ["Brand 0", "Brand 1", "Brand 2", "Brand 3", "Brand 7", "Other (3)"]);
    assert.ok(Math.abs(slices.reduce((sum, s) => sum + s.share, 0) - 104) < 0.11, "it adds up to all of them");
  });
  it("shows the same shares as the totals and the table, and what they don't add up to", () => {
    const slices = shareSlices(SETS[1]);
    assert.deepEqual(slices.map((s) => [s.label, s.share]), [["example", 29], ["BrightSpecs", 18], ["Lumeno Optical", 16], ["ClearFrames", 12], ["Lensmark", 9], ["Other", 16]]);
    assert.equal(shareSlices(SETS[0]).length, 3, "a rounding difference isn't a slice");
  });
  it("uses the same bands as before for the score", () => {
    assert.deepEqual([44, 45, 65, 66].map((n) => scoreBand(n).word), ["Negative", "Mixed", "Mixed", "Positive"]);
  });
});

describe("the saved reports", () => {
  const item = (id: string, subtitle: string | null, query: string, createdAt: string): HistoryItem => ({ id, tool: "brandperf", query, title: "Example Outdoors — Brand Performance", subtitle, location: "United States", createdAt });
  const KEY = "example.com::example outdoors::united states::en";

  it("read their numbers from their line in History", () => {
    const read = readSaved(item("1", "SoV 39.2% · sentiment 75 · 2.1k mentions · AI chat", KEY, "2026-11-24"));
    assert.deepEqual([read.brand, read.domain, read.sov, read.sentiment, read.mentions, read.mentionsText, read.byChat], ["Example Outdoors", "example.com", 39.2, 75, 2100, "2.1k", true]);
    const plain = readSaved(item("2", "SoV 0% · sentiment 0 · 12 mentions", KEY, "2026-11-24"));
    assert.deepEqual([plain.sov, plain.sentiment, plain.mentions, plain.byChat], [0, 0, 12, false]);
    const other = readSaved(item("3", "Something else", KEY, "2026-11-24"));
    assert.deepEqual([other.sov, other.sentiment, other.mentions, other.mentionsText], [null, null, null, null]);
    assert.equal(readSaved(item("4", null, KEY, "2026-11-24")).sov, null);
  });

  it("are only compared with the same site, brand, country and language", () => {
    const rows = [
      readSaved(item("3", "SoV 40% · sentiment 77 · 132 mentions", KEY, "2026-11-28")),
      readSaved(item("2", "SoV 90% · sentiment 10 · 1 mentions", "example.com::example::united states::en", "2026-11-26")),
      readSaved(item("1", "SoV 38% · sentiment 75 · 120 mentions", KEY, "2026-11-24")),
    ];
    assert.deepEqual(comparable(rows).map((r) => r.id), ["1", "3"], "oldest first");
    assert.deepEqual(comparable(rows.slice(0, 2)), []);
    assert.deepEqual(comparable([]), []);
  });

  it("have scales of three round numbers that hold every value", () => {
    for (const values of [[14, 18], [75, 81], [40], [0, 0], [29.6, 100], [19, 2100], [0.4, 0.6]]) {
      const { low, step } = trendAxis(values);
      assert.ok(low <= Math.min(...values) && low + 2 * step >= Math.max(...values), values.join());
      assert.ok(Number.isInteger(low) && Number.isInteger(step) && low >= 0);
    }
  });
});
