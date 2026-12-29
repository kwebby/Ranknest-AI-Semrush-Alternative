// The site map's sections and the crawl map's bands (components/audit/pageMap.ts).
//
//   node components/audit/__tests__/run.mjs page-map
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clickBands, layoutBands, pageName, pageSections, pathOf, shortAddress, webAddress, words } from "@/components/audit/pageMap";
import type { AuditPage, LinkGraph } from "@/lib/audit/types";

const page = (url: string) => ({ url }) as AuditPage;
const summary = (urls: string[], limit?: number) => pageSections(urls.map(page), limit).map((s) => [s.label, s.pages.length]);

const graph = (urls: string[], links: [number, number][], depths: number[] = []): LinkGraph => ({
  nodes: urls.map((id, i) => ({ id, depth: depths[i] ?? 0, score: 50, bucket: "healthy" })),
  edges: links.map(([s, t]) => ({ s, t })),
});
const bandsOf = (g: LinkGraph, total = g.nodes.length) => clickBands(g, total).bands.map((b) => [b.label, b.nodes]);

describe("names", () => {
  it("turns addresses into paths and words", () => {
    assert.equal(pathOf("https://example.com/guides/boots?a=1"), "/guides/boots?a=1");
    assert.equal(pathOf("https://example.com"), "/");
    assert.equal(words("trail-running_shoes"), "Trail running shoes");
    assert.equal(words("caf%C3%A9-menu.html"), "Café menu");
    assert.equal(words("100%-wool"), "100% wool");
    assert.equal(pageName("https://example.com/"), "Home");
    assert.equal(pageName("https://example.com/blog/wash-a-jacket"), "Wash a jacket");
  });
});

describe("addresses", () => {
  it("makes a path into a full address on the site it was found on, never a site of its own", () => {
    const page = "https://shop.e.example/boots/trail";
    assert.equal(webAddress("/logo.svg", page), "https://shop.e.example/logo.svg");
    assert.equal(webAddress("logo.svg", page), "https://shop.e.example/boots/logo.svg");
    assert.equal(webAddress("/api.example.com/x", page), "https://shop.e.example/api.example.com/x");
    assert.equal(webAddress("//cdn.e.example/a.png", page), "https://cdn.e.example/a.png");
    assert.equal(webAddress("https://cdn.e.example/a.png", page), "https://cdn.e.example/a.png");
  });

  it("gives nothing for a path with no page, or for anything that isn't a web address", () => {
    for (const address of ["/logo.svg", "logo.svg", "", "example.com"]) assert.equal(webAddress(address), null, address);
    for (const address of ["data:image/png;base64,AA", "javascript:alert(1)", "blob:https://e.example/1", "file:///etc/hosts", "http://"])
      assert.equal(webAddress(address, "https://e.example/"), null, address);
  });

  it("leaves out only the report's own site", () => {
    assert.equal(shortAddress("https://www.e.example/guides/boots", "e.example"), "/guides/boots");
    assert.equal(shortAddress("https://e.example", "www.e.example"), "/");
    assert.equal(shortAddress("https://shop.e.example/boots", "e.example"), "shop.e.example/boots");
  });
});

describe("pageSections", () => {
  it("puts a folder's own page in its section, and pages on their own in Top level", () => {
    assert.deepEqual(
      summary(["https://e.example/", "https://e.example/about", "https://e.example/blog", "https://e.example/blog/a", "https://e.example/blog/b"]),
      [["Blog", 3], ["Top level", 2]],
    );
  });

  it("groups another host's pages under that host, and treats www as the same host", () => {
    assert.deepEqual(
      summary(["https://e.example/", "https://www.e.example/about", "https://shop.e.example/boots/x"]),
      [["Top level", 2], ["shop.e.example", 1]],
    );
  });

  it("merges the smallest sections, and loses no page", () => {
    const urls = ["a", "b", "c", "d"].flatMap((folder, i) => Array.from({ length: 5 - i }, (_, n) => `https://e.example/${folder}/${n}`));
    const found = pageSections(urls.map(page), 3);
    assert.deepEqual(found.map((s) => [s.label, s.pages.length]), [["A", 5], ["B", 4], ["Other sections", 5]]);
    assert.equal(new Set(found.flatMap((s) => s.pages)).size, urls.length);
    assert.equal(new Set(found.map((s) => s.key)).size, found.length);
  });

  it("copes with no pages, and with addresses it can't read", () => {
    assert.deepEqual(pageSections([]), []);
    assert.deepEqual(summary(["not a url"]), [["Top level", 1]]);
  });
});

describe("clickBands", () => {
  const urls = ["https://e.example/a", "https://e.example/", "https://e.example/b", "https://e.example/alone"];

  it("counts clicks along the links, by the shortest path, with unreachable pages last", () => {
    // home → a → b, and home → b: b is one click away. Nothing links to "alone", which links to home.
    const g = graph(urls, [[1, 0], [0, 2], [1, 2], [3, 1]]);
    assert.equal(clickBands(g, 4).byLinks, true);
    assert.deepEqual(bandsOf(g), [["Homepage", [1]], ["1 click", [0, 2]], ["No path", [3]]]);
  });

  it("uses the crawl's depth when pages or links are missing from the graph, or the homepage is", () => {
    const depths = [1, 0, 2, 1];
    const expected = [["Depth 0", [1]], ["Depth 1", [0, 3]], ["Depth 2", [2]]];
    assert.deepEqual(bandsOf(graph(urls, [[1, 0]], depths), 5), expected, "a page is missing");
    const many = Array.from({ length: 1401 }, () => [1, 0] as [number, number]);
    assert.deepEqual(bandsOf(graph(urls, many, depths)), expected, "links are missing");
    assert.equal(clickBands(graph(["https://e.example/a"], []), 1).byLinks, false, "no homepage");
  });

  it("puts every page in exactly one band, even with loops", () => {
    const g = graph(urls, [[1, 0], [0, 1], [0, 2], [2, 0]]);
    const all = clickBands(g, 4).bands.flatMap((b) => b.nodes);
    assert.deepEqual([...all].sort(), [0, 1, 2, 3]);
  });

  it("gives nothing for an empty graph", () => {
    assert.deepEqual(clickBands({ nodes: [], edges: [] }, 0).bands, []);
  });
});

describe("layoutBands", () => {
  const size = { perRow: 4, cell: 30, left: 100, wide: 3 };

  it("never puts two pages in one place, keeps them inside the row, and stacks the bands", () => {
    const bands = [{ key: "0", label: "", nodes: [0] }, { key: "1", label: "", nodes: [1, 2, 3, 4, 5, 6] }];
    const named = new Set([0, 3]);
    const { spots, tops, height } = layoutBands(bands, (n) => n, named, size);
    assert.equal(spots.size, 7);
    assert.equal(new Set([...spots.values()].map((s) => `${s.x},${s.y}`)).size, 7);
    for (const s of spots.values()) assert.ok(s.x > 100 && s.x < 100 + 4 * 30 && s.y < height);
    assert.ok(tops[1] > spots.get(0)!.y);
    // Strongest first: 6, 5, 4, then 3, which is named and needs three cells, so it starts a row.
    assert.equal(spots.get(6)!.x, 115);
    assert.ok(spots.get(3)!.y > spots.get(4)!.y);
    assert.equal(spots.get(3)!.x, 115);
  });

  it("still works when a name is wider than the row", () => {
    const { spots } = layoutBands([{ key: "0", label: "", nodes: [0, 1] }], () => 1, new Set([0, 1]), { ...size, perRow: 2 });
    assert.notEqual(spots.get(0)!.y, spots.get(1)!.y);
  });
});
