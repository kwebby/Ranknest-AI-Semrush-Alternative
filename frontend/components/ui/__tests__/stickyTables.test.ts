// The rules behind every table's sticky header (./stickyTables). There is no DOM here, so what they do
// in a browser isn't checked.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stickyTop, tableScrollMode } from "../stickyTables";

describe("tableScrollMode", () => {
  it("a table that fits lets its wrapper go, so the header sticks to the page", () => {
    assert.equal(tableScrollMode({ contentWidth: 900, clientWidth: 1000 }), "fits");
    assert.equal(tableScrollMode({ contentWidth: 1000, clientWidth: 1000 }), "fits");
  });
  it("a sub-pixel round-up is not worth a scrollbar", () => {
    assert.equal(tableScrollMode({ contentWidth: 1001, clientWidth: 1000 }), "fits");
  });
  it("a table too wide keeps its sideways scroll, in a box the header sticks inside", () => {
    assert.equal(tableScrollMode({ contentWidth: 1002, clientWidth: 1000 }), "scrolls");
  });
});

describe("stickyTop", () => {
  it("cancels the scroller's padding, so no rows pass above a stuck header", () => {
    assert.equal(stickyTop(24), "-24px");
    assert.equal(stickyTop(20), "-20px");
  });
  it("is plain zero in a box with no padding", () => {
    assert.equal(stickyTop(0), "0px");
  });
});
