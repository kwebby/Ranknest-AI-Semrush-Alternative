// The shared Local timeline: which moments it steps through (work done close together is one step), what
// was true as of a moment, how a number changed, and the order Play and the step buttons go in.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const tl = await import("../../timeline/timeline");

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 5, h, m)).toISOString();

describe("steps", () => {
  it("puts work done within half an hour into one step, oldest first, at its last item's time", () => {
    const steps = tl.stepsOf([
      { at: at(14, 50), id: "c" },
      { at: at(13, 49), id: "a" },
      { at: at(13, 55), id: "b" },
      { at: at(20, 0), id: "d" },
      { at: "not a date", id: "x" },
    ]);
    assert.equal(steps.length, 3);
    assert.deepEqual(steps.map((s) => s.items.map((i) => i.id)), [["a", "b"], ["c"], ["d"]]);
    assert.equal(steps[0].from, at(13, 49));
    assert.equal(steps[0].at, at(13, 55));
  });

  it("starts a new step when one would cover more than six hours, even with no gap", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ at: new Date(Date.UTC(2026, 11, 5, 0, i * 20)).toISOString() }));
    const steps = tl.stepsOf(items);
    assert.ok(steps.length >= 2);
    for (const s of steps) assert.ok(Date.parse(s.at) - Date.parse(s.from) <= tl.STEP_SPAN_MS);
  });

  it("gapMs 0 gives each distinct time its own step", () => {
    assert.equal(tl.stepsOf([{ at: at(1) }, { at: at(1, 5) }, { at: at(1, 5) }], { gapMs: 0 }).length, 2);
  });

  it("is empty with nothing done", () => {
    assert.deepEqual(tl.stepsOf([]), []);
  });
});

describe("as of a date", () => {
  const scans = [{ at: at(10), v: 1 }, { at: at(12), v: 2 }, { at: at(14), v: 3 }];
  it("is the newest item at or before the date", () => {
    assert.equal(tl.asOf(scans, at(12))?.v, 2);
    assert.equal(tl.asOf(scans, at(13))?.v, 2);
    assert.equal(tl.asOf(scans, at(23))?.v, 3);
  });
  it("is nothing before the first item", () => {
    assert.equal(tl.asOf(scans, at(9)), null);
    assert.equal(tl.asOf([], at(9)), null);
  });
  it("reads another time field, and lists everything up to a date", () => {
    assert.equal(tl.asOf([{ when: at(8) }, { when: at(11) }], at(10), (x) => x.when)?.when, at(8));
    assert.deepEqual(tl.upTo(scans, at(12)).map((s) => s.v), [1, 2]);
    assert.equal(tl.indexAsOf(scans.map((s) => s.at), at(13)), 1);
    assert.equal(tl.indexAsOf(scans.map((s) => s.at), at(1)), -1);
  });
});

describe("changes", () => {
  it("says up, down or same, and whether it's good news", () => {
    assert.deepEqual(tl.changeOf(0.8, 0.6), { dir: "up", delta: 0.8 - 0.6, better: true });
    assert.equal(tl.changeOf(2.1, 2.6, { lowerIsBetter: true })?.better, true);
    assert.equal(tl.changeOf(3, 2.6, { lowerIsBetter: true })?.better, false);
    assert.deepEqual(tl.changeOf(4.7, 4.7), { dir: "same", delta: 0, better: null });
    assert.equal(tl.changeOf(2.62, 2.6, { epsilon: 0.05 })?.dir, "same");
  });
  it("is nothing when either side is unknown", () => {
    assert.equal(tl.changeOf(null, 1), null);
    assert.equal(tl.changeOf(1, undefined), null);
    assert.equal(tl.changeOf(Number.NaN, 1), null);
  });
});

describe("stepping and Play", () => {
  it("steps stay inside the timeline", () => {
    assert.equal(tl.stepBy(0, -1, 4), 0);
    assert.equal(tl.stepBy(3, 1, 4), 3);
    assert.equal(tl.stepBy(1, 1, 4), 2);
    assert.equal(tl.stepBy(0, 1, 0), 0);
  });
  it("plays from where it is to the end, one step at a time, and stops there", () => {
    assert.deepEqual(tl.playOrder(1, 4), [1, 2, 3]);
    assert.deepEqual(tl.tick(2, 4), { index: 3, playing: false });
    assert.deepEqual(tl.tick(1, 4), { index: 2, playing: true });
  });
  it("Play on the last step starts again from the first", () => {
    assert.equal(tl.playFrom(3, 4), 0);
    assert.deepEqual(tl.playOrder(3, 4), [0, 1, 2, 3]);
  });
  it("has nothing to play with one step or none", () => {
    assert.deepEqual(tl.playOrder(0, 1), [0]);
    assert.deepEqual(tl.playOrder(0, 0), [0]);
  });
  it("keeps the last step the last when new steps arrive, and the place otherwise", () => {
    assert.equal(tl.keepIndex(3, 4, 6), 5);
    assert.equal(tl.keepIndex(1, 4, 6), 1);
    assert.equal(tl.keepIndex(0, 0, 4), 3, "the first load shows the newest");
    assert.equal(tl.keepIndex(5, 6, 3), 2);
  });
});

describe("motion and words", () => {
  it("mixes numbers, and jumps halfway when one side is unknown", () => {
    assert.equal(tl.mix(0, 10, 0.5), 5);
    assert.equal(tl.mix(null, 10, 0.4), null);
    assert.equal(tl.mix(null, 10, 0.6), 10);
    assert.equal(tl.mix(3, null, 0.6), null);
    assert.equal(tl.easeOut(1), 1);
    assert.equal(tl.easeOut(0), 0);
  });
  it("labels days, with the time only when two steps share a day", () => {
    const labels = tl.stepLabels([{ at: "2026-12-01T12:00:00Z" }, { at: "2026-12-05T09:00:00Z" }, { at: "2026-12-05T18:00:00Z" }]);
    assert.ok(!/\d:\d\d/.test(labels[0]), labels[0]);
    assert.ok(/\d:\d\d/.test(labels[1]) && /\d:\d\d/.test(labels[2]), labels.join(" | "));
  });
  it("counts what happened at a step in words", () => {
    assert.equal(tl.countWords(["grid", "ai", "grid"], { grid: ["scan", "scans"], reviews: ["review pull", "review pulls"], ai: ["AI check", "AI checks"] }), "2 scans, 1 AI check");
  });
});
