// Competitor pins that overlap at the current zoom are spread around their spot (and around your own pin),
// each a safe distance from the others; pins on their own stay where they are.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { spreadPins } = await import("../../competitors/spread");

const gap = 20;
const apart = (pts: { x: number; y: number }[]) => {
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= gap * 0.85, `pins ${i} and ${j} still overlap`);
};

describe("spreading pins", () => {
  it("leaves lone pins alone and spreads a stack so no two overlap", () => {
    const items = [
      { key: "lone", x: 300, y: 300 },
      { key: "b", x: 100, y: 100 },
      { key: "c", x: 103, y: 101 },
      { key: "m", x: 98, y: 104 },
      { key: "r", x: 101, y: 99 },
    ];
    const out = spreadPins(items, gap);
    assert.deepEqual(out.get("lone"), { x: 300, y: 300, moved: false });
    const stack = ["b", "c", "m", "r"].map((k) => out.get(k)!);
    assert.ok(stack.every((p) => p.moved));
    apart(stack);
    // They stay near where they are.
    for (const p of stack) assert.ok(Math.hypot(p.x - 100, p.y - 100) < 40);
  });

  it("moves pins off your own pin, which never moves", () => {
    const you = { x: 200, y: 200 };
    const out = spreadPins([{ key: "under", x: 201, y: 202 }, { key: "far", x: 400, y: 100 }], gap, you);
    const under = out.get("under")!;
    assert.ok(under.moved && Math.hypot(under.x - you.x, under.y - you.y) >= gap * 1.5, "pushed clear of your pin");
    assert.equal(out.get("far")!.moved, false);
  });

  it("handles a big stack", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ key: `p${i}`, x: 500 + (i % 3), y: 500 + (i % 2) }));
    const out = spreadPins(items, gap);
    apart([...out.values()]);
  });
});
