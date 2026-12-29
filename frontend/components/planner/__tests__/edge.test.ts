// The planner connector's geometry (components/planner/FloatingEdge.tsx): where it attaches, and
// which part of it takes the pointer. No browser: `node components/planner/__tests__/run.mjs edge`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const f = await import("../FloatingEdge");

/** Every x of every point in a path ("M x,y L x,y", "M x y C …"), in order. */
const xs = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 0);

describe("the part of a connector that takes the pointer", () => {
  const a = { x: 0, y: 0, w: 100, h: 60 };
  const right = (gap: number) => ({ x: 100 + gap, y: 0, w: 100, h: 60 });

  it("runs on to the arrowhead's tip, where the drawn line stops at its base", () => {
    const geo = f.floatingPath(a, right(40), "end")!;
    assert.ok(Math.max(...xs(geo.path)) <= 140 - f.GAP - f.ARROW + 1e-9, "the line stops at the arrowhead's base");
    assert.equal(Math.max(...xs(geo.hitPath)), 140 - f.GAP, "the hit area reaches its tip");
    assert.equal(Math.min(...xs(geo.hitPath)), 100 + f.GAP);
  });

  it("covers both heads of a double arrow, and is the line itself with none", () => {
    const both = f.floatingPath(a, right(60), "both")!;
    assert.equal(Math.min(...xs(both.hitPath)), 100 + f.GAP);
    assert.equal(Math.max(...xs(both.hitPath)), 160 - f.GAP);
    const none = f.floatingPath(a, right(60), "none")!;
    assert.equal(none.hitPath, none.path);
  });

  it("covers the middle of the gap between items as close as neighbouring month cells", () => {
    for (const gap of [5, 6, 10, 10.4, 12, 15.7, 18, 20.8, 24, 31.4]) {
      const geo = f.floatingPath(a, right(gap), "end")!;
      const span = xs(geo.hitPath);
      const mid = 100 + gap / 2;
      assert.ok(Math.min(...span) <= mid && Math.max(...span) >= mid, `gap ${gap}: ${Math.min(...span)}…${Math.max(...span)} misses ${mid}`);
    }
  });

  it("takes in a loop's arrowhead too", () => {
    const r = { x: 0, y: 0, w: 120, h: 80 };
    const loop = f.loopPath(r, "end");
    assert.equal(Math.min(...xs(loop.hitPath).slice(-2)), r.x + r.w + f.GAP);
    assert.equal(f.loopPath(r, "none").hitPath, f.loopPath(r, "none").path);
  });
});
