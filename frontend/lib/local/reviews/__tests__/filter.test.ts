// The wall's filters and sorts, and keeping them in the page's address.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_FILTER, applyFilter, filterFromParams, filterToParams, type WallFilter } from "../filter";
import { NOW, review } from "./fixture";

const rs = [
  review({ daysAgo: 1, rating: 5, text: "Lovely hygienist, très gentille", localGuide: true }),
  review({ daysAgo: 10, rating: 1, text: "Billing problems", reply: "Sorry, we'll call you" }),
  review({ daysAgo: 50, rating: 4, text: null }),
  review({ daysAgo: 200, rating: 2, text: "Long wait" }),
  review({ daysAgo: 500, rating: 5, text: "A long review about everything that happened during the visit" }),
];
const ids = (f: Partial<WallFilter>, topic?: Set<string>) => applyFilter(rs, { ...NO_FILTER, ...f }, NOW, topic).map((r) => rs.indexOf(r));

describe("filtering the wall", () => {
  it("shows everything newest first with no filter", () => assert.deepEqual(ids({}), [0, 1, 2, 3, 4]));
  it("filters by stars", () => assert.deepEqual(ids({ stars: [1, 2] }), [1, 3]));
  it("filters answered and unanswered", () => {
    assert.deepEqual(ids({ answered: "yes" }), [1]);
    assert.deepEqual(ids({ answered: "no" }), [0, 2, 3, 4]);
  });
  it("filters to reviews with words, and from local guides", () => {
    assert.deepEqual(ids({ withText: true }), [0, 1, 3, 4]);
    assert.deepEqual(ids({ localGuide: true }), [0]);
  });
  it("filters by period", () => {
    assert.deepEqual(ids({ period: "30d" }), [0, 1]);
    assert.deepEqual(ids({ period: "12m" }), [0, 1, 2, 3]);
  });
  it("searches the text, the name and the reply, ignoring case and accents", () => {
    assert.deepEqual(ids({ query: "TRES" }), [0]);
    assert.deepEqual(ids({ query: "call you" }), [1]);
  });
  it("filters by a topic's reviews", () => assert.deepEqual(ids({ topic: "long wait" }, new Set([rs[3].id])), [3]));
  it("filters to reviews with a reply drafted here", () => {
    assert.deepEqual(applyFilter(rs, { ...NO_FILTER, drafted: true }, NOW, null, new Set([rs[1].id, rs[4].id])).map((r) => rs.indexOf(r)), [1, 4]);
    assert.deepEqual(applyFilter(rs, { ...NO_FILTER, drafted: true }, NOW, null, null), []);
  });
  it("sorts", () => {
    assert.deepEqual(ids({ sort: "oldest" }), [4, 3, 2, 1, 0]);
    assert.deepEqual(ids({ sort: "highest" }), [0, 4, 2, 3, 1]);
    assert.deepEqual(ids({ sort: "lowest" }), [1, 3, 2, 0, 4]);
    assert.deepEqual(ids({ sort: "longest" })[0], 4);
  });
});

describe("the filter in the address", () => {
  it("writes only what differs from no filter, and reads it back", () => {
    const f: WallFilter = { stars: [1, 5], answered: "no", withText: true, localGuide: false, drafted: true, period: "90d", topic: "wait time", query: "desk", sort: "lowest" };
    const p = new URLSearchParams("who=abc");
    filterToParams(f, p);
    assert.equal(p.get("stars"), "5,1");
    assert.equal(p.get("who"), "abc");
    assert.equal(p.has("guide"), false);
    assert.equal(p.get("draft"), "1");
    assert.deepEqual(filterFromParams(p), { ...f, stars: [5, 1] });
    const none = new URLSearchParams();
    filterToParams(NO_FILTER, none);
    assert.equal(none.toString(), "");
  });
  it("ignores what it doesn't understand", () => {
    assert.deepEqual(filterFromParams(new URLSearchParams("stars=9,x,3&answered=maybe&period=5y&sort=random")), { ...NO_FILTER, stars: [3] });
  });
});
