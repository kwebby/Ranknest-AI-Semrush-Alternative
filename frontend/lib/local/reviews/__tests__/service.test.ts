// What the route checks before pricing a pull, and where competitors come from (only what was already bought).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./setup";
import { set } from "./fixture";

const store = await import("../../store");
const { placeOf } = await import("../../place");
const { candidatesOf, orderOf, placesIn, progressOf } = await import("../service");
const { labelOf, quoteLines, targetPrice, tens } = await import("../order");

let n = 0;
async function business(over: { reviews?: number | null; watched?: string[] } = {}) {
  const place = placeOf({ cid: "own-cid", title: "Sample Dental Studio", latitude: 30.27, longitude: -97.74, rating: { value: 4.6, votes_count: over.reviews === undefined ? 214 : over.reviews } })!;
  const b = (await store.addBusiness(`sc-domain:service-${++n}.example`, place, { locationName: "United States" }))!;
  return over.watched ? (await store.updateBusiness(b.id, { watched: over.watched }))! : b;
}

describe("competitors to pull", () => {
  it("reads places from a grid or nearby run, whatever their shape", () => {
    assert.deepEqual(placesIn({ places: [{ cid: "a", name: "A", rating: 4.1, reviews: 9 }, { cid: "b", title: "B", rating: { value: 3.9, votes_count: 20 } }, { title: "no cid" }] }), [
      { cid: "a", name: "A", rating: 4.1, reviews: 9 },
      { cid: "b", name: "B", rating: 3.9, reviews: 20 },
    ]);
    assert.deepEqual(placesIn({ places: { c: { cid: "c", name: "C" } } }).map((p) => p.cid), ["c"]);
    assert.deepEqual(placesIn(null), []);
  });

  it("come from the newest grid scan, nearby search, watched list and earlier pulls, never the business itself", async () => {
    const b = await business({ watched: ["watched-cid"] });
    const grid = (await store.startRun(b.id, "grid", "dentist", {
      places: { "own-cid": { cid: "own-cid", name: "Sample Dental Studio" }, g1: { cid: "g1", name: "Grid Rival", rating: 4.2, reviews: 300 }, g2: { cid: "g2", name: "Map Leader", rating: 4.8, reviews: 40 } },
      points: [{ cids: ["g2", "own-cid", "g1"] }, { cids: ["g2", "g1"] }, { cids: ["own-cid", "g2"] }, { cids: null }],
    }))!;
    await store.updateRun(grid.id, { status: "done" });
    const near = (await store.startRun(b.id, "neighbours", "nearby", { places: [{ cid: "n1", name: "Nearby Rival", rating: 4.9, reviews: 12 }, { cid: "watched-cid", name: "Watched Rival" }] }))!;
    await store.updateRun(near.id, { status: "done" });
    const list = await candidatesOf(b, [set({ cid: "p1", own: false, name: "Pulled Rival", reviewsCount: 50 })]);
    // Pulled, then watched, then by top-3 places on the grid (g2: 3 of 3 points, g1: 2), then by reviews.
    assert.deepEqual(list.map((c) => [c.cid, c.source, c.pulled]), [
      ["p1", "pulled", true],
      ["watched-cid", "nearby", false],
      ["g2", "grid", false],
      ["g1", "grid", false],
      ["n1", "nearby", false],
    ]);
    assert.deepEqual(list.find((c) => c.cid === "g2")!.top3, { points: 3, of: 3 });
    // The watched one took its name from the nearby search.
    assert.equal(list.find((c) => c.cid === "watched-cid")!.name, "Watched Rival");
  });
});

describe("checking an order", () => {
  it("takes the offered first-pull sizes, and 'all' as the review count in tens, capped at 4,490", async () => {
    const b = await business({ reviews: 1234 });
    assert.deepEqual(orderOf({ own: { mode: "first", depth: 100 } }, b, [], []), [{ cid: "own-cid", name: "Sample Dental Studio", own: true, depth: 100, mode: "first" }]);
    assert.equal((orderOf({ own: { mode: "first", depth: "all" } }, b, [], []) as { depth: number }[])[0].depth, 1240);
    const huge = await business({ reviews: 9000 });
    assert.equal((orderOf({ own: { mode: "first", depth: "all" } }, huge, [], []) as { depth: number }[])[0].depth, 4490);
  });

  it("refuses sizes that aren't offered, 'all' with no count, and 'only new' before a first pull", async () => {
    const b = await business({ reviews: null });
    assert.match(String(orderOf({ own: { mode: "first", depth: 70 } }, b, [], [])), /how many/);
    assert.match(String(orderOf({ own: { mode: "first", depth: "all" } }, b, [], [])), /isn't known/);
    assert.match(String(orderOf({ own: { mode: "new", depth: 20 } }, b, [], [])), /once before/);
    assert.match(String(orderOf({}, b, [], [])), /Pick what to pull/);
  });

  it("takes 'only new' (20 or 50) once there's a pull", async () => {
    const b = await business();
    const sets = [set({ cid: "own-cid", own: true })];
    assert.equal((orderOf({ own: { mode: "new", depth: 20 } }, b, sets, []) as { mode: string }[])[0].mode, "new");
    assert.match(String(orderOf({ own: { mode: "new", depth: 100 } }, b, sets, [])), /how many/);
  });

  it("takes up to three known competitors, once each", async () => {
    const b = await business();
    const cands = ["a", "b", "c", "d"].map((cid) => ({ cid, name: cid.toUpperCase(), rating: null, reviews: 40, source: "grid" as const, pulled: false, top3: null }));
    const three = orderOf({ competitors: [{ cid: "a", depth: 50 }, { cid: "a", depth: 50 }, { cid: "b", depth: 100 }, { cid: "c", depth: "all" }] }, b, [], cands);
    assert.deepEqual((three as { cid: string; depth: number }[]).map((t) => [t.cid, t.depth]), [["a", 50], ["b", 100], ["c", 40]]);
    assert.match(String(orderOf({ competitors: ["a", "b", "c", "d"].map((cid) => ({ cid, depth: 50 })) }, b, [], cands)), /at most 3/);
    assert.match(String(orderOf({ competitors: [{ cid: "zz", depth: 50 }] }, b, [], cands)), /isn't one of/);
  });
});

describe("the progress the page asks for while collecting", () => {
  it("has each running pull's target statuses and the newest finished pull, and none of the reviews", async () => {
    const b = await business();
    const reviews = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, rating: 5, text: "A long enough review text to notice. ".repeat(4) }));
    const target = (cid: string, status: string, withReviews: boolean) => ({ cid, name: cid, own: cid === "own-cid", depth: 300, mode: "first", tag: `t-${cid}`, taskId: "x", status, postedAt: "2026-12-05T00:00:00Z", cost: 0, note: null, info: null, reviews: withReviews ? reviews : [], collectedAt: null });
    const done = (await store.startRun(b.id, "reviews", "Earlier", { version: 1, queue: "standard", locationName: "United States", languageCode: "en", targets: [target("own-cid", "done", true)] }))!;
    await store.updateRun(done.id, { status: "done" });
    const running = (await store.startRun(b.id, "reviews", "Now", { version: 1, queue: "standard", locationName: "United States", languageCode: "en", targets: [target("own-cid", "done", true), target("r1", "posted", false)] }))!;
    const p = await progressOf(b.id);
    assert.equal(p.lastId, done.id);
    assert.deepEqual(p.active.map((a) => [a.id, a.label, a.status]), [[running.id, "Now", "running"]]);
    assert.deepEqual(p.active[0].targets, [
      { cid: "own-cid", name: "own-cid", own: true, depth: 300, status: "done", note: null },
      { cid: "r1", name: "r1", own: false, depth: 300, status: "posted", note: null },
    ]);
    assert.ok(!JSON.stringify(p).includes("A long enough review"), "no review text in the answer");
    assert.equal(p.unowned, true, "nobody here is collecting it");
    await store.updateRun(running.id, { status: "failed" });
  });
});

describe("pricing an order", () => {
  it("charges per 10 reviews asked for, at the queue's list price", () => {
    assert.equal(tens(1234), 1240);
    assert.equal(tens(3), 10);
    assert.equal(targetPrice(100, "standard"), 0.0075);
    assert.equal(targetPrice(4490, "priority"), 0.6735);
    const lines = quoteLines([{ cid: "o", name: "Sample", own: true, depth: 20, mode: "new" }, { cid: "r", name: "Rival", own: false, depth: 50, mode: "first" }], "standard");
    assert.deepEqual(lines, [
      { text: "Your reviews: only the newest 20, Standard", price: 0.0015 },
      { text: "Rival: the newest 50, Standard", price: 0.00375 },
    ]);
  });
  it("names the run", () => {
    assert.equal(labelOf([{ cid: "o", name: "S", own: true, depth: 100, mode: "first" }, { cid: "r", name: "R", own: false, depth: 50, mode: "first" }]), "Newest 100 + 1 competitor");
    assert.equal(labelOf([{ cid: "o", name: "S", own: true, depth: 20, mode: "new" }]), "New reviews (20)");
    assert.equal(labelOf([{ cid: "r", name: "R", own: false, depth: 50, mode: "first" }, { cid: "q", name: "Q", own: false, depth: 50, mode: "first" }]), "Competitors' reviews (2 competitors)");
  });
});
