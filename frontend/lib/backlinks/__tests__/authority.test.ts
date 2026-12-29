// The referring domains' authority chart groups them by the score the tables show for them.
// This file uses nothing the old code didn't have, so it can also be run on that code.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { drOf } from "@/components/backlinks/items";
import { Dr } from "@/components/backlinks/marks";
import { toBacklinkOverview } from "@/lib/backlinks/mappers";

/** The groups of a real overview whose referring domains have these ranks. */
const bucketsOf = (...ranks: (number | null | undefined)[]) =>
  toBacklinkOverview({
    target: "member.test",
    mode: "domain",
    generatedAt: "2026-12-01T00:00:00.000Z",
    summary: {},
    timeseries: [],
    newLost: [],
    newLostTotals: { newBacklinks: 0, lostBacklinks: 0, newReferringDomains: 0, lostReferringDomains: 0 },
    refDomainsSample: ranks.map((rank, i) => ({ domain: `d${i}.test`, rank: rank as number })),
    competitors: [],
    topPages: [],
    anchors: [],
  }).authorityBuckets;

const groupsOf = (...ranks: (number | null | undefined)[]) =>
  Object.fromEntries(bucketsOf(...ranks).filter((b) => b.count).map((b) => [b.range, b.count]));

/** The score a table row shows for this rank, read from the real cell. Its notes and copied text must give the same one. */
const shownScore = (rank: number) => {
  const score = Number(renderToStaticMarkup(createElement(Dr, { rank })).replace(/<[^>]*>/g, ""));
  assert.equal(drOf(rank), score, `rank ${rank} in a note`);
  return score;
};

describe("the authority groups", () => {
  it("are ten, highest first, even when there are no domains", () => {
    assert.deepEqual(
      bucketsOf().map((b) => b.range),
      ["91 - 100", "81 - 90", "71 - 80", "61 - 70", "51 - 60", "41 - 50", "31 - 40", "21 - 30", "11 - 20", "0 - 10"],
    );
    assert.ok(bucketsOf().every((b) => b.count === 0));
  });

  it("read DataForSEO's rank as 0 to 1,000", () => {
    assert.deepEqual(groupsOf(50), { "0 - 10": 1 });
    assert.deepEqual(groupsOf(150), { "11 - 20": 1 });
    assert.deepEqual(groupsOf(412), { "41 - 50": 1 });
    assert.deepEqual(groupsOf(950), { "91 - 100": 1 });
    assert.deepEqual(groupsOf(95, 250, 480, 730), { "0 - 10": 1, "21 - 30": 1, "41 - 50": 1, "71 - 80": 1 });
  });

  it("hold every rank from 0 to 1,000 whose row shows a score in that group", () => {
    const wrong: string[] = [];
    for (let rank = 0; rank <= 1000; rank++) {
      const score = shownScore(rank);
      assert.ok(Number.isInteger(score), `rank ${rank} shows a score`);
      const groups = Object.entries(groupsOf(rank));
      assert.equal(groups.length, 1, `rank ${rank} is in one group`);
      const [[range, count]] = groups;
      assert.equal(count, 1, `rank ${rank} is counted once`);
      const [low, high] = range.split(" - ").map(Number);
      if (score < low || score > high) wrong.push(`rank ${rank} shows ${score} but is in ${range}`);
    }
    assert.equal(wrong.length, 0, `${wrong.length} of 1001 ranks are in the wrong group, such as: ${wrong.slice(0, 3).join("; ")}`);
  });

  it("put a score on an edge (10, 20, …) in the lower group", () => {
    for (let edge = 10; edge < 100; edge += 10) {
      const low = edge === 10 ? 0 : edge - 9;
      assert.deepEqual(groupsOf(edge * 10), { [`${low} - ${edge}`]: 1 }, `score ${edge}`);
      assert.deepEqual(groupsOf(edge * 10 + 4), { [`${low} - ${edge}`]: 1 }, `a rank that rounds down to ${edge}`);
      assert.deepEqual(groupsOf(edge * 10 + 5), { [`${edge + 1} - ${edge + 10}`]: 1 }, `a rank that rounds up to ${edge + 1}`);
    }
  });

  it("count a missing or out-of-range rank once, in the nearest group", () => {
    assert.deepEqual(groupsOf(null, undefined, NaN, 0, -5, -500), { "0 - 10": 6 });
    assert.deepEqual(groupsOf(1000, 1200), { "91 - 100": 2 });
  });
});
