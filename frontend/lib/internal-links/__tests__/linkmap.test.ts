// The link map's model (lib/internal-links/linkmap.ts): page kinds and their priority, click depth
// from the homepage, what gets drawn under the caps, sizes, search, the toolbar's spotlight, the
// path from the homepage and the selected page's link lists. Pure — no database, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildIlMap, type IlBuiltPage, type IlEdgeSeed, type IlPageSeed } from "@/lib/internal-links/build";
import { demoMap } from "@/lib/internal-links/demo";
import {
  buildLinkMapModel,
  clickDepths,
  LINK_CAP,
  LINK_CAP_ALL,
  drawLinkMap,
  findHome,
  findPage,
  litSummary,
  statusText,
  pageKind,
  pageLinks,
  pathFromHome,
  pathOf,
  searchPages,
  sizeScale,
  spotlight,
  type LinkMapKind,
} from "@/lib/internal-links/linkmap";

const O = "https://site.test";
const u = (p: string) => `${O}${p}`;

const page = (over: Partial<IlBuiltPage> & { url: string }): IlBuiltPage => ({
  title: over.url,
  indexed: true,
  inlinks: 5,
  inlinksContextual: 5,
  outlinks: 2,
  authority: 20,
  isOrphan: false,
  ...over,
});

const edge = (from: string, to: string, placement: IlEdgeSeed["placement"] = "content", extra: Partial<IlEdgeSeed> = {}): IlEdgeSeed => ({
  source: u(from),
  target: u(to),
  anchor: `${from}→${to}`,
  placement,
  ...extra,
});

/** A small site through the REAL buildIlMap, so counts and authority are what a crawl would give. */
function site(): ReturnType<typeof buildIlMap> {
  const pages: IlPageSeed[] = [
    { url: u("/"), title: "Home", indexed: true },
    { url: u("/blog"), title: "Blog", indexed: true },
    { url: u("/blog/a"), title: "Post A", indexed: true },
    { url: u("/blog/b"), title: "Post B", indexed: true },
    { url: u("/blog/c"), title: "Post C", indexed: true },
    { url: u("/docs/deep"), title: "Deep doc", indexed: true },
    { url: u("/lonely"), title: "Lonely page", indexed: true },
    { url: u("/gone"), title: "Gone", indexed: true, status: 404 },
    { url: u("/moved"), title: "Moved", indexed: true, status: 200, redirectTo: u("/new-home") },
    { url: u("/hidden"), title: "Not in Google", indexed: false },
  ];
  const edges: IlEdgeSeed[] = [
    // nav on every page → /blog
    ...pages.filter((p) => p.url !== u("/blog")).map((p) => ({ source: p.url, target: u("/blog"), anchor: "Blog", placement: "boilerplate" as const, position: "nav" as const })),
    edge("/", "/blog/a", "content", { anchor: "read post a", position: "content" }),
    edge("/blog", "/blog/a", "content", { anchor: "post a", position: "content" }),
    edge("/blog", "/blog/b", "content", { anchor: "post b", position: "content" }),
    edge("/blog/a", "/blog/b", "content", { anchor: "post b", position: "content" }),
    edge("/blog/a", "/blog/b", "content", { anchor: "the second post", position: "aside" }),
    edge("/blog/b", "/blog/c", "content", { anchor: "post c", position: "content" }),
    edge("/blog/c", "/docs/deep", "content", { anchor: "the deep doc", position: "footer" }),
    edge("/blog/c", "/gone", "content"),
    edge("/blog/b", "/moved", "content"),
    edge("/", "/hidden", "content"),
    // Without one in-content link the blog index would itself be an orphan (nav links do not count).
    edge("/", "/blog", "content", { anchor: "the blog", position: "content" }),
  ];
  return buildIlMap({ property: O, pages, edges });
}

describe("page kinds", () => {
  it("puts the most urgent kind first", () => {
    const home = u("/");
    assert.equal(pageKind(page({ url: u("/x"), status: 404, isOrphan: true }), home), "broken");
    assert.equal(pageKind(page({ url: u("/x"), status: 0 }), home), "broken");
    assert.equal(pageKind(page({ url: u("/x"), status: 503 }), home), "broken");
    assert.equal(pageKind(page({ url: u("/x"), status: 200, redirectTo: u("/y"), isOrphan: true }), home), "redirect");
    assert.equal(pageKind(page({ url: u("/x"), isOrphan: true, authority: 90 }), home), "orphan");
    assert.equal(pageKind(page({ url: u("/x"), indexed: false, authority: 90 }), home), "noindex");
    assert.equal(pageKind(page({ url: home, authority: 90, inlinksContextual: 0 }), home), "home");
    assert.equal(pageKind(page({ url: u("/x"), authority: 55, inlinksContextual: 0 }), home), "hub");
    assert.equal(pageKind(page({ url: u("/x"), authority: 54, inlinksContextual: 2 }), home), "weak");
    assert.equal(pageKind(page({ url: u("/x"), authority: 54, inlinksContextual: 3 }), home), "page");
    // A page with no fetch record (an older map) is never called broken.
    assert.equal(pageKind(page({ url: u("/x") }), home), "page");
  });

  it("finds the homepage, and the most linked spelling when several were crawled", () => {
    assert.equal(findHome([page({ url: u("/a") }), page({ url: u("/") })]), u("/"));
    assert.equal(findHome([page({ url: "http://site.test/", inlinks: 1 }), page({ url: "https://site.test/", inlinks: 9 })]), "https://site.test/");
    assert.equal(findHome([page({ url: u("/a") }), page({ url: u("/?ref=x") })]), null);
  });
});

describe("finding a page named from elsewhere", () => {
  it("matches the map's spelling, or the same page without www, with a trailing slash or another scheme", () => {
    const m = buildLinkMapModel(buildIlMap({ property: O, pages: [{ url: "https://www.site.test/blog/post", title: "Post", indexed: true }], edges: [] }));
    assert.equal(findPage(m, "https://www.site.test/blog/post"), "https://www.site.test/blog/post");
    assert.equal(findPage(m, "https://site.test/blog/post"), "https://www.site.test/blog/post", "the Brain drops www.");
    assert.equal(findPage(m, "http://site.test/blog/post/"), "https://www.site.test/blog/post");
    assert.equal(findPage(m, "https://site.test/blog/other"), null);
    assert.equal(findPage(m, null), null);
  });
});

describe("click depth", () => {
  it("counts clicks from the homepage over every link, nav included", () => {
    const urls = ["/", "/a", "/b", "/c", "/island"].map(u);
    const d = clickDepths(urls, [edge("/", "/a", "boilerplate"), edge("/a", "/b"), edge("/b", "/c"), edge("/", "/c")], u("/"));
    assert.deepEqual(Object.fromEntries([...d].map(([k, v]) => [pathOf(k), v])), { "site.test": 0, "/a": 1, "/b": 2, "/c": 1 });
    assert.equal(d.has(u("/island")), false);
  });
  it("has no depths without a homepage", () => {
    assert.equal(clickDepths([u("/a")], [], null).size, 0);
    assert.equal(clickDepths([u("/a")], [], u("/")).size, 0);
  });
});

describe("the model", () => {
  const m = buildLinkMapModel(site());
  it("gives every page one kind and a depth", () => {
    const kind = (p: string) => m.pages.get(u(p))!.kind;
    const depth = (p: string) => m.pages.get(u(p))!.depth;
    assert.equal(m.home, u("/"));
    assert.equal(kind("/"), "home");
    assert.equal(kind("/gone"), "broken");
    assert.equal(kind("/moved"), "redirect");
    assert.equal(kind("/lonely"), "orphan");
    assert.equal(kind("/hidden"), "noindex");
    assert.equal(depth("/docs/deep"), 4);
    assert.equal(depth("/lonely"), null);
    assert.equal(m.maxDepth, 4);
    assert.equal([...m.counts.values()].reduce((a, b) => a + b, 0), m.pages.size);
    assert.equal(m.hasPositions, true);
    assert.equal(m.order[0], u("/"), "the homepage leads the drawing order");
  });

  it("agrees with the demo report's own counts", () => {
    const demo = demoMap();
    const dm = buildLinkMapModel(demo);
    assert.equal(dm.counts.get("orphan") ?? 0, demo.stats.orphans);
    assert.equal((dm.counts.get("weak") ?? 0) + (dm.counts.get("hub") ?? 0) + (dm.counts.get("page") ?? 0) + (dm.counts.get("home") ?? 0), demo.stats.indexedPages - demo.stats.orphans);
    assert.equal(dm.hasPositions, false, "the demo predates positions");
  });
});

describe("what gets drawn", () => {
  const m = buildLinkMapModel(site());
  it("draws in-content links only, or every link, one line per pair", () => {
    const content = drawLinkMap(m, { scope: "content" });
    assert.equal(content.urls.length, m.pages.size);
    assert.ok(content.links.every((l) => l.placement === "content"));
    const ab = content.links.find((l) => l.source === u("/blog/a") && l.target === u("/blog/b"));
    assert.equal(ab?.count, 2, "two anchors between the same pages are one line");
    const all = drawLinkMap(m, { scope: "all" });
    assert.ok(all.links.some((l) => l.placement === "boilerplate"));
    assert.ok(all.links.length > content.links.length);
  });

  it("takes hidden kinds off the map and counts them", () => {
    const d = drawLinkMap(m, { scope: "all", hidden: new Set<LinkMapKind>(["orphan", "broken"]) });
    assert.equal(d.hiddenCount, 2);
    assert.ok(!d.urls.includes(u("/lonely")) && !d.urls.includes(u("/gone")));
    assert.ok(!d.links.some((l) => l.target === u("/gone")));
  });

  it("keeps the homepage and the strongest pages under the cap, and pins the selected one", () => {
    const d = drawLinkMap(m, { scope: "content", nodeCap: 3 });
    assert.equal(d.urls.length, 3);
    assert.equal(d.urls[0], u("/"));
    assert.equal(d.capped, m.pages.size - 3);
    const weakest = m.order[m.order.length - 1];
    const pinned = drawLinkMap(m, { scope: "content", nodeCap: 3, pin: weakest });
    assert.deepEqual(pinned.urls.slice(-1), [weakest]);
    assert.equal(pinned.capped, m.pages.size - 4);
    const hiddenPin = drawLinkMap(m, { scope: "content", nodeCap: 3, pin: u("/lonely"), hidden: new Set<LinkMapKind>(["orphan"]) });
    assert.ok(!hiddenPin.urls.includes(u("/lonely")), "a hidden kind is not pinned back in");
  });

  it("draws the pages the toolbar lit even past the cap", () => {
    const lit = spotlight(m, m.order, { kinds: new Set<LinkMapKind>(["orphan", "broken"]), depth: "any", matches: null })!;
    const d = drawLinkMap(m, { scope: "content", nodeCap: 3, extra: lit });
    assert.ok(d.urls.includes(u("/lonely")) && d.urls.includes(u("/gone")));
    assert.equal(d.urls.length, 5);
    assert.equal(d.capped, m.pages.size - 5);
    // Under the cap nothing changes.
    assert.deepEqual(drawLinkMap(m, { scope: "content", extra: lit }).urls, drawLinkMap(m, { scope: "content" }).urls);
  });

  it("keeps in-content links first under the link cap, and the pinned page's own before them", () => {
    const d = drawLinkMap(m, { scope: "all", linkCap: 5 });
    assert.equal(d.links.length, 5);
    assert.ok(d.links.every((l) => l.placement === "content"));
    assert.ok(d.cappedLinks > 0);
    const pinned = drawLinkMap(m, { scope: "all", linkCap: 5, pin: u("/docs/deep") });
    assert.equal(pinned.links[0].target, u("/docs/deep"), "the selected page keeps its lines");
    assert.ok(pinned.links.some((l) => l.source === u("/docs/deep") && l.placement === "boilerplate"));
  });
});

describe("sizes", () => {
  it("sits typical pages at 1 and the most linked near 4", () => {
    const s = sizeScale([0, 1, 2, 2, 2, 3, 40]);
    assert.equal(s(2), 1);
    assert.equal(s(40), 4);
    assert.equal(s(0), 0.6);
    assert.ok(s(3) > 1 && s(3) < 4);
  });
  it("copes with a site of zeros, and a zero median", () => {
    assert.equal(sizeScale([0, 0, 0])(0), 1);
    const s = sizeScale([0, 0, 0, 0, 10]);
    assert.equal(s(10), 4);
    assert.equal(s(0), 0.6);
  });
});

describe("search and spotlight", () => {
  const m = buildLinkMapModel(site());
  it("ranks an exact path, then prefixes, then anywhere", () => {
    const hits = searchPages(m, "blog").map((x) => pathOf(x.page.url));
    assert.equal(hits[0], "/blog");
    assert.deepEqual(new Set(hits.slice(1, 4)), new Set(["/blog/a", "/blog/b", "/blog/c"]));
    assert.deepEqual(searchPages(m, "Deep doc").map((x) => pathOf(x.page.url)), ["/docs/deep"]);
    assert.deepEqual(searchPages(m, "   "), []);
    assert.deepEqual(searchPages(m, "nothing-like-this"), []);
  });

  it("lights only pages that pass every choice, and nothing when nothing is chosen", () => {
    const urls = m.order;
    assert.equal(spotlight(m, urls, { kinds: new Set(), depth: "any", matches: null }), null);
    const orphans = spotlight(m, urls, { kinds: new Set<LinkMapKind>(["orphan"]), depth: "any", matches: null })!;
    assert.deepEqual([...orphans], [u("/lonely")]);
    const deep = spotlight(m, urls, { kinds: new Set(), depth: "deep", matches: null })!;
    assert.deepEqual(new Set(deep), new Set([u("/docs/deep"), u("/gone")]));
    const near = spotlight(m, urls, { kinds: new Set(), depth: "1", matches: null })!;
    assert.ok(near.has(u("/")) && near.has(u("/blog")) && !near.has(u("/blog/b")));
    const unreachable = spotlight(m, urls, { kinds: new Set(), depth: "unreachable", matches: null })!;
    assert.ok(unreachable.has(u("/lonely")));
    const both = spotlight(m, urls, { kinds: new Set<LinkMapKind>(["weak", "page"]), depth: "2", matches: new Set([u("/blog/a"), u("/docs/deep")]) })!;
    assert.deepEqual([...both], [u("/blog/a")]);
    const none = spotlight(m, urls, { kinds: new Set<LinkMapKind>(["orphan"]), depth: "1", matches: null })!;
    assert.equal(none.size, 0, "an empty set (not null) when choices match nothing");
  });
});

describe("path from the homepage", () => {
  const m = buildLinkMapModel(site());
  it("is the shortest chain of links of the drawn scope", () => {
    assert.deepEqual(pathFromHome(m, u("/docs/deep"), "content")?.map(pathOf), ["site.test", "/blog/a", "/blog/b", "/blog/c", "/docs/deep"]);
    assert.deepEqual(pathFromHome(m, u("/"), "content"), [u("/")]);
    assert.equal(pathFromHome(m, u("/lonely"), "all"), null);
  });
  it("can need nav links that the in-content view does not draw", () => {
    const pages: IlPageSeed[] = [
      { url: u("/"), title: "Home", indexed: true },
      { url: u("/pricing"), title: "Pricing", indexed: true },
      { url: u("/plans"), title: "Plans", indexed: true },
    ];
    const mm = buildLinkMapModel(buildIlMap({ property: O, pages, edges: [edge("/", "/pricing", "boilerplate"), edge("/pricing", "/plans")] }));
    assert.equal(pathFromHome(mm, u("/plans"), "content"), null);
    assert.deepEqual(pathFromHome(mm, u("/plans"), "all")?.map(pathOf), ["site.test", "/pricing", "/plans"]);
  });
});

describe("the selected page's links", () => {
  const m = buildLinkMapModel(site());
  it("splits in/out by placement, counts anchors and where the links sit", () => {
    const b = pageLinks(m, u("/blog/b"));
    assert.deepEqual(b.inContent.map((e) => pathOf(e.source)).sort(), ["/blog", "/blog/a", "/blog/a"]);
    assert.equal(b.inSitewide.length, 0);
    assert.deepEqual(b.outContent.map((e) => pathOf(e.target)).sort(), ["/blog/c", "/moved"]);
    assert.equal(b.outSitewide.length, 1);
    assert.deepEqual(b.anchors, [
      { text: "post b", count: 2 },
      { text: "the second post", count: 1 },
    ]);
    assert.deepEqual(b.positions, [
      { position: "content", count: 2 },
      { position: "aside", count: 1 },
    ]);
    const blog = pageLinks(m, u("/blog"));
    assert.equal(blog.inSitewide.length, m.pages.size - 1);
    assert.deepEqual(blog.positions, [
      { position: "content", count: 1 },
      { position: "nav", count: m.pages.size - 1 },
    ]);
  });
  it("has no positions on a map whose crawl did not record them", () => {
    const dm = buildLinkMapModel(demoMap());
    assert.equal(pageLinks(dm, "https://mailflow.example/pricing").positions, null);
  });
});

describe("a large site", () => {
  it("builds and draws 5,000 pages and 60,000 links without stalling", () => {
    const n = 5000;
    const pages: IlPageSeed[] = Array.from({ length: n }, (_, i) => ({ url: i ? u(`/p/${i}`) : u("/"), title: `Page ${i}`, indexed: true }));
    const edges: IlEdgeSeed[] = [];
    for (let i = 1; i < n; i++) {
      edges.push({ source: pages[i].url, target: u("/"), anchor: "Home", placement: "boilerplate" });
      edges.push({ source: pages[Math.floor(i / 3)].url, target: pages[i].url, anchor: `child ${i}`, placement: "content" });
      for (let k = 1; k <= 10; k++) edges.push({ source: pages[i].url, target: pages[(i * 7 + k * 13) % n].url, anchor: `see ${k}`, placement: k > 8 ? "boilerplate" : "content" });
    }
    const map = buildIlMap({ property: O, pages, edges });
    const t0 = performance.now();
    const m = buildLinkMapModel(map);
    const drawn = drawLinkMap(m, { scope: "all" });
    const hits = searchPages(m, "page 4");
    const path = pathFromHome(m, pages[n - 1].url, "content");
    const ms = performance.now() - t0;
    assert.equal(drawn.urls.length, 2000);
    assert.equal(drawn.capped, 3000);
    assert.ok(drawn.links.length <= LINK_CAP_ALL && drawn.links.some((l) => l.placement === "boilerplate"), "nav links are drawn too");
    const content = drawLinkMap(m, { scope: "content", linkCap: LINK_CAP });
    assert.ok(content.links.length <= LINK_CAP && content.links.every((l) => l.placement === "content"));
    assert.ok(hits.length > 0 && path && path.length > 1);
    assert.ok(ms < 2500, `model + draw + search + path took ${Math.round(ms)} ms`);
  });
});

describe("search reads a pasted address", () => {
  const W = "https://www.site.test";
  const pages: IlPageSeed[] = [
    { url: `${W}/`, title: "Home", indexed: true },
    { url: `${W}/blog`, title: "Blog", indexed: true },
    { url: `${W}/blog/post`, title: "A post", indexed: true },
    { url: `${W}/blog/post-2`, title: "Another post", indexed: true },
    { url: `${W}/features`, title: "Features", indexed: true },
    { url: `${W}/guides/agents`, title: "The llms.txt guide", indexed: true },
    { url: `${W}/blog/caf%C3%A9?x=1`, title: "Café", indexed: true },
  ];
  const m = buildLinkMapModel(buildIlMap({ property: W, pages, edges: [] }));
  const first = (q: string) => pathOf(searchPages(m, q)[0]?.page.url ?? "");
  it("names the page an address points at, ahead of its siblings", () => {
    assert.equal(first(`${W}/`), "site.test", "the full homepage address is the homepage");
    assert.equal(searchPages(m, "https://site.test/").length, 1, "and lights nothing else");
    assert.equal(first("https://site.test/blog/"), "/blog", "a trailing slash and no www");
    assert.ok(searchPages(m, "https://site.test/blog/").length >= 3, "the blog's pages light up too");
    assert.equal(first(`${W}/blog/post?utm_source=x#faq`), "/blog/post", "tracking parameters and a #fragment");
    assert.equal(first("site.test/blog/post/"), "/blog/post", "no scheme");
    assert.equal(first("http://site.test/blog/post"), "/blog/post", "another scheme");
    assert.equal(first("  /BLOG/Post/  "), "/blog/post", "a bare path, any case, trailing slash");
    assert.equal(first(`${W}/blog/café?x=1`), "/blog/caf%C3%A9?x=1", "a real query string still counts when the page has one");
  });
  it("searches text that only looks like an address as text", () => {
    assert.deepEqual(searchPages(m, "llms.txt").map((x) => pathOf(x.page.url)), ["/guides/agents"]);
    assert.deepEqual(searchPages(m, "https://elsewhere.test/blog/post"), []);
  });
});

describe("a path shown on the map", () => {
  it("is drawn whole past the cap, its hops kept ahead of other links", () => {
    const m = buildLinkMapModel(site());
    const path = pathFromHome(m, u("/docs/deep"), "content")!;
    const d = drawLinkMap(m, { scope: "content", nodeCap: 2, linkCap: path.length - 1, pin: u("/docs/deep"), pins: path });
    for (const step of path) assert.ok(d.urls.includes(step), `${pathOf(step)} drawn`);
    const hops = new Set(d.links.map((l) => `${l.source}>${l.target}`));
    for (let i = 1; i < path.length; i++) assert.ok(hops.has(`${path[i - 1]}>${path[i]}`), `hop to ${pathOf(path[i])} drawn`);
  });
});

describe("what the report counts", () => {
  it("matches the report's own orphan and weakly-linked numbers", () => {
    for (const map of [site(), demoMap()]) {
      const m = buildLinkMapModel(map);
      assert.equal(m.reportCounts.orphan, map.stats.orphans);
      assert.equal(m.reportCounts.weak, map.stats.weakPages);
    }
  });
  it("says a fetch status in words", () => {
    assert.equal(statusText(undefined), null);
    assert.equal(statusText(0), "Could not be fetched");
    assert.equal(statusText(404), "404 Not found");
    assert.equal(statusText(410), "410 Gone");
    assert.equal(statusText(403), "403 Forbidden");
    assert.equal(statusText(429), "429 Too many requests");
    assert.equal(statusText(503), "503 Server error");
    assert.equal(statusText(418), "418 Client error");
    assert.equal(statusText(200), "200 OK");
  });
});

describe("nofollow links in", () => {
  it("are listed apart from the followed ones that Links in counts", () => {
    const pages: IlPageSeed[] = [
      { url: u("/"), title: "Home", indexed: true },
      { url: u("/a"), title: "A", indexed: true },
      { url: u("/b"), title: "B", indexed: true },
    ];
    const map = buildIlMap({ property: O, pages, edges: [edge("/", "/b", "content", { nofollow: true }), edge("/a", "/b")] });
    const m = buildLinkMapModel(map);
    const b = pageLinks(m, u("/b"));
    assert.deepEqual(b.inContent.map((e) => pathOf(e.source)), ["/a"]);
    assert.deepEqual(b.inNofollow.map((e) => pathOf(e.source)), ["site.test"]);
    assert.equal(m.pages.get(u("/b"))!.page.inlinksContextual, b.inContent.length);
  });
});

describe("the lit line", () => {
  const m = buildLinkMapModel(site());
  const input = { kinds: new Set<LinkMapKind>(["weak", "page"]), depth: "any" as const, matches: null };
  it("says how many the choices match in the whole crawl when the map draws fewer", () => {
    const drawn = drawLinkMap(m, { scope: "content", nodeCap: 3 });
    const lit = spotlight(m, drawn.urls, input);
    const sum = litSummary(m, lit, input, new Set(), false)!;
    const all = spotlight(m, m.order, input)!;
    assert.equal(sum.total, all.size);
    assert.ok(sum.shown < sum.total);
    assert.equal(litSummary(m, null, input, new Set(), false), null);
  });
  it("counts the matches a legend-hidden kind keeps off the map", () => {
    const hidden = new Set<LinkMapKind>(["orphan"]);
    const orphanOnly = { kinds: new Set<LinkMapKind>(["orphan"]), depth: "any" as const, matches: null };
    const drawn = drawLinkMap(m, { scope: "content", hidden });
    const sum = litSummary(m, spotlight(m, drawn.urls, orphanOnly), orphanOnly, hidden, false)!;
    assert.deepEqual([sum.shown, sum.total, sum.hidden], [0, 0, 1]);
  });
});
