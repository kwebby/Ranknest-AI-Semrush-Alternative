// The Clicks view's layout (linkmap/clicks), and which property a typed address means (address).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildLinkMapModel, type LinkMapKind } from "@/lib/internal-links/linkmap";
import type { IlBuiltPage, IlEdgeSeed } from "@/lib/internal-links/build";
import { host, propertyFor, short } from "../address";
import { ALL_WIRES, BOX_H, COLUMN_STEP, MAX_COLUMNS, layoutClicks, wiresAlong, wiresOf } from "../linkmap/clicks";

const at = (path: string) => `https://example.com${path}`;
const page = (path: string, more: Partial<IlBuiltPage> = {}): IlBuiltPage => ({
  url: at(path), title: path, indexed: true, inlinksContextual: 5, outlinks: 1, authority: 10, isOrphan: false, inlinks: 5, ...more,
});
const link = (from: string, to: string, more: Partial<IlEdgeSeed> = {}): IlEdgeSeed => ({ source: at(from), target: at(to), anchor: "x", placement: "content", ...more });
const none: ReadonlySet<LinkMapKind> = new Set();

describe("the Clicks layout", () => {
  const model = buildLinkMapModel({
    pages: [page("/"), page("/a", { authority: 30 }), page("/b"), page("/a/deep"), page("/lost", { isOrphan: true }), page("/island")],
    edges: [link("/", "/a"), link("/", "/b"), link("/a", "/a/deep"), link("/a", "/a/deep", { anchor: "again" }), link("/b", "/a"), link("/lost", "/a"), link("/", "/b", { placement: "boilerplate" })],
  });
  const layout = layoutClicks(model, { scope: "content", hidden: none });
  const column = (path: string) => layout.boxes.get(at(path))?.column;

  it("puts each page in the column for its clicks, with orphans and unreachable pages apart", () => {
    assert.deepEqual(["/", "/a", "/b", "/a/deep", "/lost", "/island"].map(column), ["0", "1", "1", "2", "orphan", "unreachable"]);
    assert.deepEqual(layout.columns.map((c) => [c.label, c.total]), [
      ["Homepage", 1], ["1 click", 2], ["2 clicks", 1], ["No page links to these in its text", 1], ["Not reachable from home", 1],
    ]);
    assert.ok(layout.boxes.get(at("/a"))!.y < layout.boxes.get(at("/b"))!.y, "the stronger page comes first");
  });

  it("keeps every box inside the drawing, and none of them overlap", () => {
    const boxes = [...layout.boxes.values()];
    for (const b of boxes) assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= layout.width && b.y + BOX_H <= layout.height, b.url);
    for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + BOX_H <= b.y || b.y + BOX_H <= a.y, `${a.url} and ${b.url}`);
  });

  it("draws one line for each pair of pages, and a page's own links when it's picked", () => {
    const pairs = (list: { source: string; target: string }[]) => list.map((w) => `${short(w.source)}>${short(w.target)}`).sort();
    assert.equal(layout.mode, "all");
    assert.deepEqual(pairs(layout.wires), ["/>/a", "/>/b", "/a>/a/deep", "/b>/a", "/lost>/a"]);
    assert.deepEqual(pairs(wiresOf(model, layout, at("/a/deep"), "content")), ["/a>/a/deep"]);
    assert.deepEqual(pairs(wiresAlong(layout, [at("/"), at("/a"), at("/a/deep")])), ["/>/a", "/a>/a/deep"]);
    for (const w of layout.wires) assert.doesNotMatch(w.d, /NaN|undefined|Infinity/);
  });

  it("leaves out hidden kinds and their links", () => {
    const less = layoutClicks(model, { scope: "content", hidden: new Set<LinkMapKind>(["orphan"]) });
    assert.equal(less.boxes.has(at("/lost")), false);
    assert.ok(!less.wires.some((w) => w.source === at("/lost")));
  });

  it("copes with a crawl that has no homepage, or no pages", () => {
    const noHome = layoutClicks(buildLinkMapModel({ pages: [page("/x"), page("/y")], edges: [link("/x", "/y")] }), { scope: "all", hidden: none });
    assert.deepEqual(noHome.columns.map((c) => c.key), ["unreachable"]);
    const empty = layoutClicks(buildLinkMapModel({ pages: [], edges: [] }), { scope: "all", hidden: none });
    assert.equal(empty.boxes.size, 0);
    assert.ok(Number.isFinite(empty.width) && Number.isFinite(empty.height));
  });

  it("on a big, deep site, shows some of each column, always the picked page, and only the link that first reaches each one", () => {
    const pages = [page("/")];
    const edges: IlEdgeSeed[] = [];
    for (let i = 0; i < 300; i += 1) {
      pages.push(page(`/p${i}`, { authority: 50 - (i % 50) }));
      edges.push(link("/", `/p${i}`), link(`/p${i}`, `/p${(i * 7) % 300}`), link(`/p${(i * 3) % 300}`, `/p${i}`));
    }
    for (let d = 0; d < 15; d += 1) {
      pages.push(page(`/d${d}`));
      edges.push(link(d ? `/d${d - 1}` : "/p0", `/d${d}`));
    }
    const big = buildLinkMapModel({ pages, edges });
    const last = big.order.filter((u) => big.pages.get(u)!.depth === 1).pop()!;
    const first = layoutClicks(big, { scope: "content", hidden: none, pins: [last] });
    const one = first.columns.find((c) => c.key === "1")!;
    assert.deepEqual([one.total, one.shown], [300, COLUMN_STEP + 1]);
    assert.ok(first.boxes.has(last));
    assert.equal(first.columns.length, MAX_COLUMNS);
    assert.equal(first.columns[MAX_COLUMNS - 1].label, "9+ clicks");
    const all = layoutClicks(big, { scope: "content", hidden: none, limits: { "1": 500 } });
    assert.equal(all.mode, "first");
    assert.ok(edges.length > ALL_WIRES);
    assert.equal(new Set(all.wires.map((w) => w.target)).size, all.wires.length, "one line into each page");
  });
});

describe("the property a typed address means", () => {
  const properties = ["sc-domain:example.com", "https://shop.example.com/", "https://example.com/blog/"].map((siteUrl) => ({ siteUrl }));
  const is = (typed: string, preferred: string | null = null) => propertyFor(typed, properties, preferred);

  it("is a connected property's own name, however its site is written", () => {
    for (const typed of ["example.com", " Example.com ", "www.example.com", "https://example.com", "https://www.example.com/", "sc-domain:example.com"]) {
      assert.equal(is(typed).toLowerCase(), "sc-domain:example.com", typed);
    }
    assert.equal(is("shop.example.com"), "https://shop.example.com/");
    assert.equal(is("https://example.com/blog/"), "https://example.com/blog/");
  });

  it("is the one picked in the sidebar when two are the same site", () => {
    const two = [{ siteUrl: "sc-domain:example.com" }, { siteUrl: "https://example.com/" }];
    assert.equal(propertyFor("example.com", two, "https://example.com/"), "https://example.com/");
    assert.equal(propertyFor("example.com", two, null), "sc-domain:example.com");
    assert.equal(propertyFor("example.com", properties, "https://example.com/blog/"), "sc-domain:example.com", "a folder isn't the whole site");
  });

  it("is the address itself for any other site", () => {
    assert.equal(is("other.com"), "https://other.com/");
    assert.equal(is("https://other.com/x"), "https://other.com/x");
    assert.equal(is("notexample.com"), "https://notexample.com/");
    assert.equal(is("  "), "");
  });

  it("shows the site's name in the field to start with", () => {
    assert.equal(host("sc-domain:example.com"), "example.com");
    assert.equal(is(host("sc-domain:example.com"), "sc-domain:example.com"), "sc-domain:example.com");
  });
});
