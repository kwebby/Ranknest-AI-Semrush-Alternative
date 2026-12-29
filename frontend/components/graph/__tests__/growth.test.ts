import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_BARS, buildGrowth, countAtDay, countAtProgress, dayAtProgress, dayDate } from "../growth";
import { readMotion, type GraphMotion } from "../motion";

const at = (month: number, date: number, hour = 12) => new Date(2026, month - 1, date, hour).getTime();

describe("buildGrowth", () => {
  it("needs two nodes, a date on each, and two different days", () => {
    assert.equal(buildGrowth([]), null);
    assert.equal(buildGrowth([{ id: "a", at: 5 }]), null);
    assert.equal(buildGrowth([{ id: "a", at: at(6, 1) }, { id: "b" }]), null);
    assert.equal(buildGrowth([{ id: "a", at: at(6, 1) }, { id: "b", at: NaN }]), null);
    assert.equal(buildGrowth([{ id: "a", at: at(6, 1, 8) }, { id: "b", at: at(6, 1, 20) }]), null);
    assert.equal(buildGrowth([{ id: "a", at: at(6, 1, 23) }, { id: "b", at: at(6, 2, 1) }])?.span.days, 2);
  });

  it("puts nodes in date order and counts them into bars", () => {
    const g = buildGrowth([{ id: "late", at: at(6, 4) }, { id: "first", at: at(6, 1) }, { id: "tie 1", at: at(6, 2) }, { id: "tie 2", at: at(6, 2) }]);
    assert.ok(g);
    assert.deepEqual(g.ids, ["first", "tie 1", "tie 2", "late"]);
    assert.deepEqual(g.span.bars, [1, 2, 0, 1]);
    assert.deepEqual([1, 2, 3, 4].map((d) => countAtDay(g, d)), [1, 3, 3, 4]);
  });

  it("never draws more than the most bars, and every node is in one", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `${i}`, at: at(1, 1) + i * 86_400_000 }));
    const g = buildGrowth(nodes);
    assert.equal(g?.span.bars.length, MAX_BARS);
    assert.equal(g?.span.bars.reduce((sum, n) => sum + n, 0), 300);
  });
});

describe("a replay", () => {
  // Two quiet months, then 500 things on the last day: a backfill, or a busy first session.
  const busy = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `quiet ${i}`, at: at(6, 1) + i * 6 * 86_400_000 })),
    ...Array.from({ length: 500 }, (_, i) => ({ id: `busy ${i}`, at: at(8, 1) })),
  ];

  it("starts with nothing and ends with everything", () => {
    const g = buildGrowth(busy);
    assert.ok(g);
    assert.equal(countAtProgress(g, 0), 0);
    assert.equal(countAtProgress(g, 1), 510);
    assert.equal(dayAtProgress(g, 0), 0);
    assert.equal(dayAtProgress(g, 1), g.span.days);
  });

  it("brings a busy day in one after another, never all at once", () => {
    const g = buildGrowth(busy);
    assert.ok(g);
    let most = 0;
    for (let i = 1; i <= 100; i += 1) most = Math.max(most, countAtProgress(g, i / 100) - countAtProgress(g, (i - 1) / 100));
    assert.ok(most <= 12, `${most} of 510 nodes came in one hundredth of the replay`);
  });

  it("never goes back in time", () => {
    const g = buildGrowth(busy);
    assert.ok(g);
    for (let i = 1; i <= 500; i += 1) assert.ok(dayAtProgress(g, i / 500) >= dayAtProgress(g, (i - 1) / 500));
  });
});

describe("dayDate", () => {
  it("names the day a point is in, across a clock change", () => {
    const g = buildGrowth([{ id: "a", at: at(3, 1) }, { id: "b", at: at(11, 30) }]);
    assert.ok(g);
    const name = (day: number | null) => dayDate(g.span, day).toDateString();
    assert.equal(name(1), new Date(2026, 2, 1).toDateString());
    assert.equal(name(0.2), name(1));
    assert.equal(name(1.2), new Date(2026, 2, 2).toDateString());
    assert.equal(name(120), new Date(2026, 2, 120).toDateString());
    assert.equal(name(null), new Date(2026, 10, 30).toDateString());
  });
});

describe("readMotion", () => {
  const usual: GraphMotion = { play: true, speed: 1, signals: true, lean: true, labels: true, cloud: true };
  it("takes saved choices, and the defaults for anything missing or wrong", () => {
    assert.deepEqual(readMotion(null, usual), usual);
    assert.deepEqual(readMotion("not json", usual), usual);
    assert.deepEqual(readMotion("[]", usual), usual);
    assert.deepEqual(readMotion('{"play":false,"speed":2,"cloud":false}', usual), { ...usual, play: false, speed: 2, cloud: false });
    assert.deepEqual(readMotion('{"play":"no","speed":40,"lean":1}', usual), usual);
  });
});
