// Where generated posts sit (lib/flow/layout): a grid beside their document, rows as tall as their
// tallest post, cells kept by slot (a post the user moved away leaves its cell empty, so the rest
// do not shuffle), never on top of another node, and on a saved canvas placed clear of everything
// already there. Pure: no canvas, no database.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const L = await import("../layout");
type Box = import("../layout").Box;

const SOURCE: Box = { id: "doc", x: 0, y: 0, w: 380, h: 600 };
const post = (i: number, h: number, slot = i): Box & { slot: number } => ({ id: `p${i}`, x: 0, y: 0, w: 320, h, slot });
const placed = (grid: Map<string, { x: number; y: number }>, boxes: Box[]): Box[] => boxes.map((b) => ({ ...b, ...grid.get(b.id)! }));
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
function assertNoOverlap(boxes: Box[]) {
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], boxes[j]), `${boxes[i].id} overlaps ${boxes[j].id}`);
}

describe("the post grid", () => {
  it("lays nine posts of any height in three columns beside the document, rows as tall as their tallest", () => {
    const heights = [300, 520, 410, 900, 360, 380, 610, 330, 700];
    const posts = heights.map((h, i) => post(i, h));
    const grid = L.postGrid(SOURCE, posts, []);
    assert.deepEqual(grid.get("p0"), { x: 480, y: 0 });
    assert.deepEqual(grid.get("p1"), { x: 840, y: 0 });
    assert.deepEqual(grid.get("p2"), { x: 1200, y: 0 });
    assert.deepEqual(grid.get("p3"), { x: 480, y: 520 + 48 }, "row 2 starts below row 1's tallest");
    assert.deepEqual(grid.get("p6"), { x: 480, y: 568 + 900 + 48 });
    assertNoOverlap([SOURCE, ...placed(grid, posts)]);
  });

  it("keeps cells by slot: a post moved away leaves a hole, a clash takes the next free cell, an empty row closes", () => {
    const posts = [post(0, 300, 0), post(1, 300, 1), post(2, 300, 2), post(5, 300, 5), post(6, 300, 6), post(7, 300, 6)];
    const grid = L.postGrid(SOURCE, posts, []);
    assert.deepEqual(grid.get("p5"), { x: 1200, y: 348 }, "slot 5 keeps its cell though 3 and 4 are gone");
    assert.deepEqual(grid.get("p6"), { x: 480, y: 696 });
    assert.deepEqual(grid.get("p7"), { x: 840, y: 696 }, "the clash went to slot 7");
    const gap = L.postGrid(SOURCE, [post(0, 300, 0), post(9, 300, 9)], []);
    assert.deepEqual(gap.get("p9"), { x: 480, y: 348 }, "rows 2 and 3 were empty: closed up");
  });

  it("moves the whole grid right past anything in the way, and nothing overlaps", () => {
    const obstacles: Box[] = [
      { id: "note", x: 500, y: 200, w: 240, h: 160 },
      { id: "sticky", x: 1700, y: 1000, w: 190, h: 190 },
    ];
    const posts = [0, 1, 2, 3, 4].map((i) => post(i, 420));
    const grid = L.postGrid(SOURCE, posts, obstacles);
    assert.equal(grid.get("p0")!.x, 740 + 100, "past the note; the sticky is below the grid");
    assertNoOverlap([SOURCE, ...obstacles, ...placed(grid, posts)]);
    // A sticky that the shifted grid would then hit pushes it on past that one too.
    const pushed = L.postGrid(SOURCE, posts, [obstacles[0], { ...obstacles[1], y: 860 }]);
    assert.equal(pushed.get("p0")!.x, 1890 + 100);
    assertNoOverlap([SOURCE, obstacles[0], { ...obstacles[1], y: 860 }, ...placed(pushed, posts)]);
  });

  it("reads the stored placement markers strictly", () => {
    assert.ok(L.samePoint({ x: 10, y: 20 }, { x: 10.2, y: 19.8 }));
    assert.ok(!L.samePoint({ x: 10, y: 20 }, { x: 12, y: 20 }), "dragged two pixels: the user's");
    assert.ok(!L.samePoint({ x: 1, y: 1 }, null));
    assert.deepEqual(L.placedAtOf({ placedAt: { x: 1, y: 2 } }), { x: 1, y: 2 });
    assert.equal(L.placedAtOf({ placedAt: { x: "1", y: 2 } }), null);
    assert.equal(L.slotOf({ slot: 3 }), 3);
    assert.equal(L.slotOf({ slot: -1 }), null);
    assert.equal(L.slotOf({}), null, "a node with no slot (every older canvas) is never laid out");
    assert.equal(L.nextSlot([null, 2, 0]), 3);
    assert.equal(L.nextSlot([]), 0);
    assert.deepEqual(L.provisionalPostPosition({ x: 100, y: 50, w: 380 }, 4), { x: 100 + 380 + 100 + 360, y: 50 + 388 });
  });
});

describe("new posts on a saved canvas (AI chat's flow_repurpose)", () => {
  const nodes = [
    { id: "doc", type: "content", position: { x: 0, y: 0 }, measured: { width: 380, height: 640 }, data: { kind: "content" } },
    { id: "old1", type: "social", position: { x: 480, y: 0 }, measured: { width: 320, height: 500 }, data: { kind: "social", slot: 0, placedAt: { x: 480, y: 0 } } },
    { id: "old2", type: "social", position: { x: 840, y: 0 }, data: { kind: "social", slot: 1, placedAt: { x: 840, y: 0 } } },
    { id: "stray", type: "sticky", position: { x: 1300, y: 40 }, data: { kind: "sticky", w: 190, h: 190 } },
  ];
  const edges = [
    { source: "doc", target: "old1" },
    { source: "doc", target: "old2" },
  ];

  it("takes the slots after the document's posts and keeps clear of every node there", () => {
    const cells = L.placeNewPostsIn(nodes, edges, "doc", 3);
    assert.deepEqual(cells.map((c) => c.slot), [2, 3, 4]);
    const boxes = nodes.map(L.storedBox) as Box[];
    assert.deepEqual(boxes[1], { id: "old1", x: 480, y: 0, w: 320, h: 500 }, "the measured size the canvas saved");
    assert.deepEqual(boxes[3], { id: "stray", x: 1300, y: 40, w: 190, h: 190 });
    assertNoOverlap([...boxes, ...cells.map((c, i) => ({ id: `n${i}`, x: c.position.x, y: c.position.y, w: 320, h: 340 }))]);
    assert.deepEqual(L.placeNewPostsIn(nodes, edges, "missing", 2), []);
  });
});
