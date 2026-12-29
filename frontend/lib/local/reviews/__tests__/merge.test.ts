// Pulls merged into the wall: by review id with the newest pull winning, the user's business first, and how
// much of history the pulls cover (a small "only new" pull that doesn't reach back leaves a gap).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gotAll, mergeRuns, type PullRun } from "../merge";
import type { PullData, PullTarget, Review } from "../types";
import { NOW, review } from "./fixture";

function target(over: Partial<PullTarget> & { cid: string; reviews: Review[] }): PullTarget {
  return {
    name: over.cid === "me" ? "Sample Dental Studio" : `Rival ${over.cid}`,
    own: over.cid === "me",
    depth: 50,
    mode: "first",
    tag: `t-${over.cid}`,
    taskId: "task",
    status: "done",
    postedAt: new Date(NOW).toISOString(),
    cost: 0.00375,
    note: null,
    info: { cid: over.cid, placeId: null, name: null, rating: 4.5, reviewsCount: 500, itemsCount: over.reviews.length },
    collectedAt: new Date(NOW).toISOString(),
    ...over,
  };
}
const run = (day: number, targets: PullTarget[]): PullRun => ({ createdAt: new Date(NOW + day * 86_400_000).toISOString(), data: { version: 1, queue: "standard", locationName: "United States", languageCode: "en", targets } as PullData });
const days = (from: number, count: number, step = 1) => Array.from({ length: count }, (_, i) => review({ daysAgo: from + i * step }));

describe("merging pulls", () => {
  it("puts the user's business first, then competitors by name, newest review first", () => {
    const sets = mergeRuns([run(0, [target({ cid: "z", reviews: days(1, 3) }), target({ cid: "me", reviews: days(1, 3) }), target({ cid: "a", reviews: days(1, 3) })])], "me");
    assert.deepEqual(sets.map((s) => s.cid), ["me", "a", "z"]);
    assert.equal(sets[0].own, true);
    const times = sets[0].reviews.map((r) => Date.parse(r.at!));
    assert.deepEqual(times, [...times].sort((x, y) => y - x));
  });

  it("merges by review id, the newer pull's copy winning (a reply can come later)", () => {
    const first = days(1, 50, 2);
    const answered = { ...first[0], reply: "Thanks!", replyAt: new Date(NOW).toISOString() };
    const later = [review({ daysAgo: 0.5 }), answered, ...first.slice(1, 19)];
    const [s] = mergeRuns([run(0, [target({ cid: "me", reviews: first })]), run(1, [target({ cid: "me", depth: 20, mode: "new", reviews: later })])], "me");
    assert.equal(s.reviews.length, 51);
    assert.equal(s.reviews.find((r) => r.id === first[0].id)!.reply, "Thanks!");
    assert.equal(s.pulls, 2);
  });

  it("leaves out targets that weren't collected", () => {
    const sets = mergeRuns([run(0, [target({ cid: "me", reviews: days(1, 2) }), target({ cid: "x", status: "failed", reviews: [] }), target({ cid: "y", status: "posted", reviews: [] })])], "me");
    assert.deepEqual(sets.map((s) => s.cid), ["me"]);
  });

  it("takes Google's figures from the newest pull", () => {
    const a = target({ cid: "me", reviews: days(1, 2), info: { cid: "me", placeId: null, name: "Old name", rating: 4.4, reviewsCount: 90, itemsCount: 2 } });
    const b = target({ cid: "me", reviews: days(1, 2), info: { cid: "me", placeId: null, name: "New name", rating: 4.5, reviewsCount: 95, itemsCount: 2 } });
    const [s] = mergeRuns([run(1, [b]), run(0, [a])], "me");
    assert.equal(s.name, "New name");
    assert.equal(s.rating, 4.5);
    assert.equal(s.reviewsCount, 95);
  });
});

describe("coverage", () => {
  it("is complete when a pull got as many reviews as Google counts, or fewer than asked and about all Google counts", () => {
    const info = (reviewsCount: number | null) => ({ cid: null, placeId: null, name: null, rating: 4, reviewsCount, itemsCount: 0 });
    assert.equal(gotAll({ depth: 50, reviews: days(1, 12), info: null }), true);
    assert.equal(gotAll({ depth: 50, reviews: days(1, 50), info: info(50) }), true);
    assert.equal(gotAll({ depth: 50, reviews: days(1, 47), info: info(50) }), true);
    assert.equal(gotAll({ depth: 50, reviews: days(1, 50), info: info(300) }), false);
    // DataForSEO stopped short: 12 back of 50 asked, but Google counts 300.
    assert.equal(gotAll({ depth: 50, reviews: days(1, 12), info: info(300) }), false);
    const [s] = mergeRuns([run(0, [target({ cid: "me", reviews: days(1, 12), info: info(12) })])], "me");
    assert.deepEqual(s.coverage, { complete: true, since: null, gap: false });
  });

  it("covers from the oldest review of a partial pull", () => {
    const rs = days(1, 50, 3);
    const [s] = mergeRuns([run(0, [target({ cid: "me", reviews: rs })])], "me");
    assert.equal(s.coverage.complete, false);
    assert.equal(s.coverage.since, rs[49].at);
    assert.equal(s.coverage.gap, false);
  });

  it("stays without gaps when an 'only new' pull reaches back to what's held", () => {
    const old = days(10, 50, 3);
    const fresh = [...days(1, 10), ...old.slice(0, 10)];
    const [s] = mergeRuns([run(0, [target({ cid: "me", reviews: old })]), run(9, [target({ cid: "me", depth: 20, mode: "new", reviews: fresh })])], "me");
    assert.equal(s.coverage.gap, false);
    assert.equal(s.coverage.since, old[49].at);
  });

  it("has a gap when an 'only new' pull doesn't reach back, and covers only from it", () => {
    const old = days(100, 50, 3);
    const fresh = days(1, 20);
    const [s] = mergeRuns([run(0, [target({ cid: "me", reviews: old })]), run(99, [target({ cid: "me", depth: 20, mode: "new", reviews: fresh })])], "me");
    assert.equal(s.coverage.gap, true);
    assert.equal(s.coverage.complete, false);
    assert.equal(s.coverage.since, fresh[19].at);
    assert.equal(s.reviews.length, 70);
  });

  it("stays complete after a full pull when later pulls join up", () => {
    const all = days(5, 30, 2);
    const fresh = [...days(1, 3), ...all.slice(0, 17)];
    const info = { cid: "me", placeId: null, name: null, rating: 4.5, reviewsCount: 30, itemsCount: 30 };
    const [s] = mergeRuns([run(0, [target({ cid: "me", depth: 50, reviews: all, info })]), run(4, [target({ cid: "me", depth: 20, mode: "new", reviews: fresh, info: { ...info, reviewsCount: 33 } })])], "me");
    assert.deepEqual(s.coverage, { complete: true, since: null, gap: false });
  });
});
