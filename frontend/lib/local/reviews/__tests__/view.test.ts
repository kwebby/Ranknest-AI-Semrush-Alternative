// The Reviews page's tab and the wall's page, worked out and kept in the address.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_VIEW, clampPage, pageCount, pageOf, pageSlice, rangeOf, rangeWords, viewFromParams, viewToParams } from "../view";
import { NO_FILTER, filterFromParams, filterToParams } from "../filter";

describe("page maths", () => {
  it("counts pages, at least one", () => {
    assert.equal(pageCount(300, 48), 7);
    assert.equal(pageCount(288, 48), 6);
    assert.equal(pageCount(0, 48), 1);
    assert.equal(pageCount(1, 24), 1);
  });
  it("keeps a page to one that exists", () => {
    assert.equal(clampPage(9, 300, 48), 7);
    assert.equal(clampPage(0, 300, 48), 1);
    assert.equal(clampPage(Number.NaN, 300, 48), 1);
    assert.equal(clampPage(3.7, 300, 48), 3);
  });
  it("finds the page a review is on", () => {
    assert.equal(pageOf(0, 48), 1);
    assert.equal(pageOf(47, 48), 1);
    assert.equal(pageOf(48, 48), 2);
    assert.equal(pageOf(299, 24), 13);
  });
  it("says which reviews a page shows", () => {
    assert.deepEqual(rangeOf(2, 60, 300), { from: 61, to: 120 });
    assert.deepEqual(rangeOf(7, 48, 300), { from: 289, to: 300 });
    assert.deepEqual(rangeOf(99, 48, 300), { from: 289, to: 300 });
    assert.deepEqual(rangeOf(1, 48, 0), { from: 0, to: 0 });
    assert.equal(rangeWords(2, 60, 300), "Reviews 61–120 of 300");
    assert.equal(rangeWords(1, 48, 1200), "Reviews 1–48 of 1,200");
    assert.equal(rangeWords(3, 24, 49), "Review 49 of 49");
    assert.equal(rangeWords(1, 24, 1), "Review 1 of 1");
    assert.equal(rangeWords(1, 24, 0), "No reviews");
  });
  it("slices a page", () => {
    const list = Array.from({ length: 50 }, (_, i) => i);
    assert.deepEqual(pageSlice(list, 3, 24), [48, 49]);
    assert.deepEqual(pageSlice(list, 9, 24), [48, 49]);
    assert.deepEqual(pageSlice([], 2, 24), []);
  });
});

describe("the view in the address", () => {
  it("writes only what differs from the usual, and reads it back", () => {
    const p = new URLSearchParams("business=abc&stars=1");
    viewToParams({ tab: "wall", page: 3, size: 24 }, p);
    assert.equal(p.toString(), "business=abc&stars=1&tab=wall&page=3&size=24");
    assert.deepEqual(viewFromParams(p), { tab: "wall", page: 3, size: 24 });
    viewToParams(DEFAULT_VIEW, p);
    assert.equal(p.toString(), "business=abc&stars=1");
  });
  it("opens every tab by its name, and an old Numbers link at Summary", () => {
    for (const tab of ["summary", "months", "topics", "targets", "competitors", "reply", "wall"] as const) assert.equal(viewFromParams(new URLSearchParams(`tab=${tab}`)).tab, tab);
    assert.equal(viewFromParams(new URLSearchParams("tab=numbers")).tab, "summary");
    const p = new URLSearchParams();
    viewToParams({ ...DEFAULT_VIEW, tab: "summary" }, p);
    assert.equal(p.has("tab"), false, "the usual tab adds nothing");
  });
  it("ignores what it doesn't understand", () => {
    assert.deepEqual(viewFromParams(new URLSearchParams("tab=map&page=-2&size=1000")), DEFAULT_VIEW);
    assert.deepEqual(viewFromParams(new URLSearchParams("page=2.5&size=96")), { ...DEFAULT_VIEW, size: 96 });
  });
  it("keeps the filter and the view apart in one address", () => {
    const p = new URLSearchParams("business=abc&tab=wall&page=4");
    filterToParams({ ...NO_FILTER, stars: [1], topic: "wait time" }, p);
    assert.deepEqual(viewFromParams(p), { tab: "wall", page: 4, size: 48 });
    assert.deepEqual(filterFromParams(p), { ...NO_FILTER, stars: [1], topic: "wait time" });
  });
});
