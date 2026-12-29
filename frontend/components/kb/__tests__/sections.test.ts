// The Knowledge Base page's sums: every page is in exactly one section (folder, subdomain, top-level
// or another site), the totals add up, and the map's boxes fill the map without overlapping.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OTHER, TOP, heatLevel, pathOf, propertyHost, sectionsOf, treemap } from "../sections";

const page = (url: string, chunkCount = 1) => ({ url, chunkCount });

describe("sectionsOf", () => {
  const pages = [
    page("https://example.com/", 2),
    page("https://www.example.com/about", 1),
    page("https://example.com/blog", 1),
    page("https://example.com/blog/a", 4),
    page("https://example.com/blog/2026/b", 5),
    page("https://example.com/guides/c", 3),
    page("https://shop.example.com/tents/d", 6),
    page("https://notexample.com/blog/e", 50),
    page("not an address", 1),
  ];
  const sections = sectionsOf(pages, "sc-domain:example.com");

  it("puts folders, subdomains and top-level pages in their own sections, biggest first", () => {
    assert.deepEqual(
      sections.map((s) => [s.name, s.pages.length, s.chunks]),
      [
        ["/blog", 3, 10],
        ["shop.example.com", 1, 6],
        ["/guides", 1, 3],
        [TOP, 2, 3],
        [OTHER, 2, 51],
      ],
    );
  });

  it("puts a site whose name only ends the same with other sites, and those last however big they are", () => {
    assert.ok(sections.at(-1)?.pages.some((p) => p.url.includes("notexample.com")));
  });

  it("puts every page in exactly one section", () => {
    assert.equal(sections.flatMap((s) => s.pages).length, pages.length);
    assert.equal(new Set(sections.flatMap((s) => s.pages)).size, pages.length);
  });

  it("reads both kinds of property", () => {
    for (const property of ["sc-domain:example.com", "https://example.com/", "https://www.example.com/blog/"]) assert.equal(propertyHost(property), "example.com");
    assert.deepEqual(sectionsOf([], "sc-domain:example.com"), []);
  });

  it("shows a path with its query, and an address it can't read as it is", () => {
    assert.equal(pathOf("https://example.com/a/b?c=1"), "/a/b?c=1");
    assert.equal(pathOf("nope"), "nope");
  });
});

describe("treemap", () => {
  const values = [512, 318, 236, 68, 52, 0];
  const boxes = treemap(values, (v) => v, 800, 420);

  it("draws every item, inside the map", () => {
    assert.equal(boxes.length, values.length);
    for (const b of boxes) {
      assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= 800 + 1e-6 && b.y + b.h <= 420 + 1e-6, JSON.stringify(b));
      assert.ok(b.w > 0 && b.h > 0, JSON.stringify(b));
    }
  });

  it("sizes boxes by value, and fills the map", () => {
    const area = boxes.reduce((sum, b) => sum + b.w * b.h, 0);
    assert.ok(Math.abs(area - 800 * 420) < 1, String(area));
    const of = (v: number) => boxes.filter((b) => b.item === v).map((b) => b.w * b.h)[0];
    assert.ok(Math.abs(of(512) / of(68) - 512 / 68) < 0.01);
  });

  it("never overlaps", () => {
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
        assert.ok(!overlap, JSON.stringify([a, b]));
      }
    }
  });

  it("has nothing to draw without items or room", () => {
    assert.deepEqual(treemap([], () => 1, 800, 420), []);
    assert.deepEqual(treemap([1], () => 1, 0, 420), []);
  });
});

describe("heatLevel", () => {
  it("spreads the range over five steps, with the biggest on the last", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((v) => heatLevel(v, 0, 5)), [0, 1, 2, 3, 4, 4]);
  });

  it("is the middle step when everything is the same", () => {
    assert.equal(heatLevel(3, 3, 3), 2);
  });
});
