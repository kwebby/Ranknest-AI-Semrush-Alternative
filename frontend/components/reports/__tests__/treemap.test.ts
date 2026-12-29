// The treemap (treemap.ts): areas match the values, the tiles fill the box without overlapping, and
// empty input draws nothing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitSmall, treemap } from "../treemap";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} isn't ${b}`);

describe("treemap", () => {
  it("gives each item an area in proportion to its value, and fills the box", () => {
    const values = [7680, 4222, 4215, 2783, 2211, 900, 40, 1];
    const total = values.reduce((s, v) => s + v, 0);
    const tiles = treemap(values, (v) => v, 846, 400);
    assert.equal(tiles.length, values.length);
    for (const t of tiles) {
      near(t.w * t.h, (t.item * 846 * 400) / total);
      assert.ok(t.x >= -0.01 && t.y >= -0.01 && t.x + t.w <= 846.01 && t.y + t.h <= 400.01);
    }
    near(tiles.reduce((s, t) => s + t.w * t.h, 0), 846 * 400);
  });

  it("never overlaps two tiles", () => {
    const tiles = treemap([50, 30, 30, 12, 9, 9, 3], (v) => v, 600, 300);
    for (const a of tiles) {
      for (const b of tiles) {
        if (a === b) continue;
        const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        assert.ok(across < 0.01 || down < 0.01);
      }
    }
  });

  it("leaves out items with no value, and draws nothing without a size", () => {
    assert.deepEqual(treemap([4, 0], (v) => v, 100, 50).map((t) => t.item), [4]);
    assert.deepEqual(treemap([0, 0], (v) => v, 100, 50), []);
    assert.deepEqual(treemap([], (v: number) => v, 100, 50), []);
    assert.deepEqual(treemap([1, 2], (v) => v, 0, 50), []);
  });
});

describe("splitSmall", () => {
  const self = (v: number) => v;
  it("sets the long tail aside without losing any of it", () => {
    const values = [5000, 2000, 900, ...Array(200).fill(3), 0];
    const { shown, rest } = splitSmall(values, self, 24);
    assert.deepEqual(shown, [5000, 2000, 900]);
    assert.equal([...shown, ...rest].reduce((s, v) => s + v, 0), values.reduce((s, v) => s + v, 0));
  });
  it("never draws more than the limit", () => {
    const { shown, rest } = splitSmall(Array(40).fill(10), self, 24);
    assert.equal(shown.length, 24);
    assert.equal(rest.length, 16);
  });
  it("draws a lone small item, and everything when there's little of it", () => {
    assert.deepEqual(splitSmall([1000, 1], self, 24), { shown: [1000, 1], rest: [] });
    assert.deepEqual(splitSmall([3, 9, 5], self, 24), { shown: [9, 5, 3], rest: [] });
    assert.deepEqual(splitSmall([], self, 24), { shown: [], rest: [] });
  });
});
