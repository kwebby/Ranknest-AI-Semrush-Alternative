// parsePage (lib/audit/crawl): the built-in crawler's reading of a page, and the warnings a report
// makes of it. The tag rules themselves are tested in lib/html/__tests__; here each fact must reach
// the snapshot, and markup written another way must not raise (or hide) a warning. Pure, made-up pages.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePage } from "../crawl";
import { buildAuditReport } from "../report";
import type { SiteSnapshot } from "../types";

const D = "shop.test";
const parse = (html: string, path = "/") => parsePage(`https://${D}${path}`, 200, new Headers({ "content-type": "text/html" }), html, 0, true, 10, D);

/** A page with nothing to warn about in its tags, unless `head`, `html` or `body` say otherwise. */
const doc = (head: string, body = "", html = `<html lang="en">`) =>
  `<!doctype html>${html}<head><meta charset="utf-8"><title>Boots for every season</title>${head}</head><body><main><h1>Boots</h1><p>${"Warm boots for long walks. ".repeat(60)}</p>${body}</main></body></html>`;

const site: SiteSnapshot = {
  domain: D,
  robotsFound: true,
  aiBots: [],
  llmsTxt: { found: true, valid: true, fullFound: true },
  hasAbout: true,
  hasContact: true,
  orgSchema: true,
  orgSameAs: true,
  multiLang: false,
};
/** The ids of every warning on these pages, page by page. */
const warnings = (...pages: string[]): string[][] => {
  const snapshots = pages.map((html, i) => parse(html, `/p${i}`));
  const report = buildAuditReport({ target: D, siteUrl: null, pages: snapshots, site, tier: "full" });
  return snapshots.map((s) => report.pages.find((p) => p.url === s.url)!.issueIds);
};

describe("descriptions and their warnings", () => {
  it("different descriptions with the same words before an apostrophe are not duplicates", () => {
    const [a, b] = warnings(
      doc(`<meta name="description" content="Find the year's best boots. It's easy.">`),
      doc(`<meta name="description" content="Find the year's best coats. It's easy.">`),
    );
    assert.ok(!a.includes("desc-duplicate") && !b.includes("desc-duplicate"));
    assert.ok(!a.includes("desc-missing"));
  });

  it("the same description written two ways still is", () => {
    const [a, b] = warnings(
      doc(`<meta name="description" content="The year&#39;s best &quot;boots&quot;">`),
      doc(`<meta content='The year&apos;s best "boots"' name=description>`),
    );
    assert.ok(a.includes("desc-duplicate") && b.includes("desc-duplicate"));
  });

  it("content first, single quotes or no quotes is not missing", () => {
    for (const tag of [`<meta content="Boots" name="description">`, `<meta name='description' content='Say "hi" to boots'>`, `<meta name=description content=Boots>`, `<meta name = "description" content = "Boots">`]) {
      assert.ok(!warnings(doc(tag))[0].includes("desc-missing"), tag);
    }
  });

  it("no description, an empty one, or one only in a comment or a script is", () => {
    const tag = `<meta name="description" content="Boots">`;
    for (const head of ["", `<meta name="description" content="">`, `<meta name="description">`, `<!-- ${tag} -->`, `<script>'${tag}'</script>`]) {
      assert.ok(warnings(doc(head))[0].includes("desc-missing"), head);
    }
  });
});

describe("the other tags and their warnings", () => {
  it("noindex, however the tag is written", () => {
    for (const tag of [`<meta name="robots" content="noindex">`, `<meta content='NOINDEX' name='robots'>`, `<meta name=robots content=noindex>`]) {
      const [ids] = warnings(doc(tag));
      assert.ok(ids.includes("noindex"), tag);
      // Not meant to rank, so it isn't asked for what a ranking page needs.
      assert.ok(!ids.includes("desc-missing"), tag);
    }
  });

  it("a commented-out noindex leaves the page indexable", () => {
    const [ids] = warnings(doc(`<!-- <meta name="robots" content="noindex"> --><script>"<meta name='robots' content='noindex'>"</script>`));
    assert.ok(!ids.includes("noindex"));
    assert.ok(ids.includes("desc-missing"));
  });

  it("canonical, social, viewport and language tags in another order or with no quotes aren't missing", () => {
    const [ids] = warnings(
      doc(
        `<link href=https://${D}/p0 rel=canonical><meta content="Boots" property=og:title><meta content=summary name=twitter:card><meta content="width=device-width" name=viewport>`,
        "",
        `<html class=no-js lang=en-GB>`,
      ),
    );
    for (const id of ["canonical-missing", "no-open-graph", "no-twitter-card", "no-viewport", "no-lang", "no-charset"]) assert.ok(!ids.includes(id), id);
  });

  it("the same tags in a comment or a script are missing", () => {
    const tags = `<link rel="canonical" href="https://${D}/p0"><meta name="twitter:card" content="summary"><meta name="viewport" content="x">`;
    for (const head of [`<!-- ${tags} -->`, `<script>'${tags}'</script>`]) {
      const [ids] = warnings(doc(head));
      for (const id of ["canonical-missing", "no-twitter-card", "no-viewport"]) assert.ok(ids.includes(id), `${id} with ${head}`);
    }
  });

  it("a canonical with &amp; is compared with the page it names", () => {
    const target = parsePage(`https://${D}/list?a=1&b=2`, 404, new Headers({ "content-type": "text/html" }), "", 0, true, 10, D);
    const page = parse(doc(`<link rel="canonical" href="https://${D}/list?a=1&amp;b=2">`), "/p0");
    assert.equal(page.canonical, target.url);
  });

  it("alt text with an apostrophe, or with no quotes, isn't missing", () => {
    const alts = (body: string) => warnings(doc("", body))[0].includes("img-alt-missing");
    assert.equal(alts(`<img src="a.jpg" alt="Men's boots"><img alt=Boots src=b.jpg>`), false);
    assert.equal(alts(`<img src="a.jpg" data-alt="Boots">`), true);
    assert.equal(alts(`<!-- <img src="a.jpg"> --><script>"<img src='a.jpg'>"</script><img src="b.jpg" alt="Boots">`), false);
  });

  it("an author and dates, in any order; microdata dates on any tag", () => {
    const meta = parse(doc(`<meta content="Ana O'Neil" name="author"><meta content='2026-01-02' property='article:published_time'><meta content=2026-02-03 property=article:modified_time>`));
    assert.deepEqual([meta.author, meta.publishedDate, meta.modifiedDate], ["Ana O'Neil", "2026-01-02", "2026-02-03"]);
    const micro = parse(doc("", `<span itemprop="datePublished" content="2026-01-02">Friday</span><time content="2026-02-03" itemprop=dateModified>`));
    assert.deepEqual([micro.publishedDate, micro.modifiedDate], ["2026-01-02", "2026-02-03"]);
    const none = parse(doc("", `<span itemprop="datePublished">Friday</span><!-- <meta property="article:modified_time" content="2026-02-03"> -->`));
    assert.deepEqual([none.publishedDate, none.modifiedDate], [null, null]);
    assert.equal(parse(doc(`<script type="application/ld+json">{"datePublished":"2026-01-02"}</script>`)).publishedDate, "2026-01-02");
  });

  it("http:// images and scripts on an https page are mixed content, quoted or not; a plain link is not", () => {
    const mixed = (body: string) => parse(doc("", body)).mixedContent;
    for (const tag of [`<img src="http://x.test/a.jpg">`, `<img alt="it's" src='http://x.test/a.jpg'>`, `<script src=http://x.test/a.js></script>`]) assert.equal(mixed(tag), true, tag);
    for (const tag of [`<a href="http://x.test/">x</a>`, `<!-- <img src="http://x.test/a.jpg"> -->`, `<img src="https://x.test/?from=http://y.test">`]) assert.equal(mixed(tag), false, tag);
  });
});

describe("images, links, structured data and structure", () => {
  it("images: the real src and alt; none (null), empty, or written", () => {
    assert.deepEqual(parse(doc("", `<img alt="Men's boots" data-src="lazy.jpg" src="real.jpg"><img src=a.jpg alt=Boots><img src='b.jpg' alt><img src="c.jpg"><img alt='5 > 3 "x"'>`)).images, [
      { src: "real.jpg", alt: "Men's boots" },
      { src: "a.jpg", alt: "Boots" },
      { src: "b.jpg", alt: "" },
      { src: "c.jpg", alt: null },
      { src: "", alt: '5 > 3 "x"' },
    ]);
  });

  it("links: whole addresses, nofollow and text", () => {
    const page = parse(
      doc(
        "",
        `<a href="/men's-boots" rel='nofollow sponsored'>Men&#39;s <b>boots</b></a><a rel=nofollow href=/sale>Sale</a><a class="x" title="a > b" href='/a?b=1&amp;c=2'>A &amp; B</a>
         <a href="https://other.test/x">Out</a><a data-href="/no">none</a><a href="mailto:a@b.test">mail</a><a href="#top">top</a><a name="x">anchor</a>
         <!-- <a href="/old">old</a> --><script>"<a href='/js'>js</a>"</script><a href="/open">Open <a href="/next">Next`,
      ),
    );
    assert.deepEqual(
      [...page.internalLinks, ...page.externalLinks].map((l) => [l.href, l.anchor, l.nofollow]),
      [
        [`https://${D}/men's-boots`, "Men's boots", true],
        [`https://${D}/sale`, "Sale", true],
        [`https://${D}/a?b=1&c=2`, "A & B", false],
        [`https://${D}/open`, "Open", false],
        [`https://${D}/next`, "Next", false],
        ["https://other.test/x", "Out", false],
      ],
    );
  });

  it("structured data: any attribute order, quotes left alone, none from a comment or a cut-off script", () => {
    const page = parse(
      doc(
        `<script data-x="1" type='application/ld+json'>{"@type":"Product","name":"<b>Men's</b> &amp;"}</script><script type=application/ld+json>{"@type":"Organization"}</script>
         <!-- <script type="application/ld+json">{"@type":"Hidden"}</script> --><script type="application/ld+json">{broken}</script>`,
        `<script type="application/ld+json">{"@type":"Cut"}`,
      ).replace("</main></body></html>", ""),
    );
    assert.deepEqual(page.schemaTypes, ["Product", "Organization"]);
    assert.deepEqual(page.jsonLd[0], { "@type": "Product", name: "<b>Men's</b> &amp;" });
  });

  it("a main, a table or a list counts only as a real tag", () => {
    const flags = (html: string) => {
      const p = parse(html);
      return [p.hasSemanticMain, p.hasTables, p.hasLists];
    };
    assert.deepEqual(flags(`<article></article><table></table><ol></ol>`), [true, true, true]);
    assert.deepEqual(flags(`<!-- <main><table><ul> --><script>"<main><table><ul>"</script><main-nav></main-nav>`), [false, false, false]);
  });

  it("words: comments, scripts and styles are not on the page", () => {
    assert.equal(parse(`<p>one<!-- <p>hidden > words</p> -->two</p><script>three</script><style>four</style><p>five&nbsp;six</p>`).wordCount, 4);
  });

  it("a tag named after something every object inherits is just a tag", () => {
    const page = parse(doc("", `<constructor>text</constructor><tostring></tostring><meta name="constructor" content="x">`));
    assert.deepEqual(page.h1, ["Boots"]);
  });

  it("nothing at all is an empty page, not a crash", () => {
    for (const html of ["", "<", "<!--", "<html", "<title>", "<script>"]) {
      const page = parse(html);
      assert.deepEqual([page.title, page.metaDescription, page.wordCount <= 1], ["", "", true], JSON.stringify(html));
    }
  });
});
