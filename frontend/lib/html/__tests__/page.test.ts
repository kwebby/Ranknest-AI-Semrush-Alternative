// lib/html/page: what a page says about itself, whatever order, quotes or spacing its tags use, and
// never from a comment or a script. The expected values are what crawler/extract.py's lookups return
// for the same pages (checked with BeautifulSoup 4.14.3 and lxml 6.0.4), so an audit reads a page the
// same with the crawler running or not. The last block holds the known differences. Pure.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countWords, firstMeta, firstWords, hasMetaPrefix, readPage, visibleText } from "../page";

const doc = (head: string, body = "<h1>Boots</h1>", html = `<html lang="en">`) => `<!doctype html>${html}<head><title>Shop</title>${head}</head><body>${body}</body></html>`;
const description = (head: string) => firstMeta(readPage(doc(head)).names, "description");
const robots = (head: string) => firstMeta(readPage(doc(head)).names, "robots");
const canonical = (head: string) => readPage(doc(head)).canonical;

describe("meta description", () => {
  const cases: [string, string, string][] = [
    ["an apostrophe inside double quotes", `<meta name="description" content="Find the year's best boots. It's easy.">`, "Find the year's best boots. It's easy."],
    ["double quotes inside single quotes", `<meta name='description' content='Say "hi" to boots'>`, 'Say "hi" to boots'],
    ["content before name", `<meta content="Boots for winter" name="description">`, "Boots for winter"],
    ["content first, single quotes, an apostrophe as an entity", `<meta content='The year&#39;s best' name='description'>`, "The year's best"],
    ["other attributes before, between and after", `<meta data-rh="true" name="description" id="d" content="Boots" class="x">`, "Boots"],
    ["no quotes", `<meta name=description content=Boots>`, "Boots"],
    ["no quotes, content first", `<meta content=Boots name=description>`, "Boots"],
    ["mixed quotes", `<meta name=description content='Boots'>`, "Boots"],
    ["extra spaces", `<meta   name = "description"   content  =  "Boots for winter"   >`, "Boots for winter"],
    ["line breaks between attributes", `<meta\n  name="description"\n\tcontent="Boots"\n/>`, "Boots"],
    ["no space between attributes", `<meta name="description"content="Boots">`, "Boots"],
    ["an upper-case tag", `<META NAME="description" CONTENT="Boots">`, "Boots"],
    ["&quot;, &#39; and &amp;", `<meta name="description" content="&quot;Tom &amp; Jerry&#39;s&quot;">`, `"Tom & Jerry's"`],
    ["other entities", `<meta name="description" content="Caf&eacute; &#x2019; &hellip; &#146;">`, "Café ’ … ’"],
    ["an entity written as text", `<meta name="description" content="Write &amp;quot; for a quote">`, "Write &quot; for a quote"],
    ["line breaks in the value are kept", `<meta name="description" content="Boots for\n  winter\r\nand summer">`, "Boots for\n  winter\nand summer"],
    ["spaces around the value are not", `<meta name="description" content="\n  Boots \t ">`, "Boots"],
    ["a > in the value", `<meta name="description" content="Boots > shoes">`, "Boots > shoes"],
    ["a tag in the value", `<meta name="description" content="<b>Boots</b> <!-- x -->">`, "<b>Boots</b> <!-- x -->"],
    ["missing", ``, ""],
    ["empty", `<meta name="description" content="">`, ""],
    ["only spaces", `<meta name="description" content="   ">`, ""],
    ["no content attribute", `<meta name="description">`, ""],
    ["the first of two counts", `<meta name="description" content="First"><meta name="description" content="Second">`, "First"],
    ["even an empty first", `<meta name="description" content=""><meta name="description" content="Second">`, ""],
    ["the first of a repeated attribute", `<meta name="description" content="One" content="Two">`, "One"],
    ["not a look-alike attribute", `<meta data-name="description" content="Wrong"><meta name="description" data-content="Wrong" content="Right">`, "Right"],
    ["not a longer name", `<meta name="description-old" content="Wrong"><meta name="twitter:description" content="Wrong">`, ""],
    ["not og:description", `<meta property="og:description" content="OG"><meta name="description" content="Real">`, "Real"],
    ["not in a comment", `<!-- <meta name="description" content="OLD"> --><meta name="description" content="NEW">`, "NEW"],
    ["only in a comment is missing", `<!-- <meta name="description" content="OLD"> -->`, ""],
    ["not in a script", `<script>var t = '<meta name="description" content="SCRIPT">';</script><meta name="description" content="NEW">`, "NEW"],
    ["only in a script is missing", `<script type="text/template"><meta name="description" content="SCRIPT"></script>`, ""],
    ["not in a style", `<style>a:after{content:'<meta name="description" content="STYLE">'}</style>`, ""],
    ["not in a quoted value", `<meta name="x" content='<meta name="description" content="INNER">'><meta name="description" content="OUTER">`, "OUTER"],
  ];
  for (const [name, head, expected] of cases) it(name, () => assert.equal(description(head), expected));

  it("not in a textarea or the title", () => {
    const page = readPage(`<title><meta name="description" content="T"></title><textarea><meta name="description" content="A"></textarea>`);
    assert.equal(page.names.size, 0);
  });
});

describe("robots, canonical, hreflang", () => {
  it("robots, in any order and quotes", () => {
    for (const tag of [`<meta name="robots" content="noindex, follow">`, `<meta content='noindex, follow' name='robots'>`, `<meta content="noindex, follow" name=robots>`, `<meta name = robots content = "noindex, follow">`]) {
      assert.equal(robots(tag), "noindex, follow", tag);
    }
    assert.equal(robots(`<!-- <meta name="robots" content="noindex"> --><script>"<meta name='robots' content='noindex'>"</script>`), "");
  });

  it("keeps every robots tag, the first one first", () => {
    assert.deepEqual(readPage(doc(`<meta name="robots" content="index"><meta content=noindex name=robots>`)).names.get("robots"), ["index", "noindex"]);
  });

  it("canonical, in any order and quotes, its & and ' intact", () => {
    const cases: [string, string][] = [
      [`<link href="https://x.test/boots" rel="canonical">`, "https://x.test/boots"],
      [`<link rel='canonical' data-x="1" href='https://x.test/boots'>`, "https://x.test/boots"],
      [`<link rel=canonical href=https://x.test/boots/>`, "https://x.test/boots/"],
      [`<link rel="canonical" href="https://x.test/men's-boots">`, "https://x.test/men's-boots"],
      [`<link rel="canonical" href="https://x.test/?a=1&amp;b=2">`, "https://x.test/?a=1&b=2"],
      [`<link rel="canonical" href="https://x.test/?a=1&copy=2&lang=en">`, "https://x.test/?a=1&copy=2&lang=en"],
      [`<link rel="shortlink canonical" href=" https://x.test/a ">`, "https://x.test/a"],
      [`<link rel="canonical"><link rel="canonical" href="https://x.test/2">`, ""],
      [`<!-- <link rel="canonical" href="https://old.test/"> -->`, ""],
      [`<script>"<link rel='canonical' href='/js'>"</script><link rel="canonical" href="/real">`, "/real"],
    ];
    for (const [tag, expected] of cases) assert.equal(canonical(tag), expected, tag);
  });

  it("hreflang, in any order and quotes; a feed is not one", () => {
    const page = readPage(
      doc(`<link hreflang="fr" href="/fr" rel="alternate"><link rel='alternate' hreflang='x-default' href='/l&apos;hiver?a=1&amp;b=2'><link rel=alternate hreflang=es href=/es>
        <link rel="alternate" type="application/rss+xml" href="/feed"><link rel="alternate" hreflang="" href="/none"><!-- <link rel="alternate" hreflang="it" href="/it"> -->`),
    );
    assert.deepEqual(page.hreflang, [
      { lang: "fr", href: "/fr" },
      { lang: "x-default", href: "/l'hiver?a=1&b=2" },
      { lang: "es", href: "/es" },
    ]);
  });
});

describe("Open Graph, Twitter, viewport, language, charset", () => {
  const facts = (head: string) => {
    const page = readPage(doc(head));
    return { og: hasMetaPrefix(page.properties, "og:"), twitter: hasMetaPrefix(page.names, "twitter:"), viewport: page.names.has("viewport") };
  };
  const none = { og: false, twitter: false, viewport: false };

  it("in any order and quotes", () => {
    for (const q of [`"`, `'`, ""]) {
      assert.deepEqual(facts(`<meta content=${q}x${q} property=${q}og:title${q}>`), { ...none, og: true });
      assert.deepEqual(facts(`<meta content=${q}x${q} name=${q}twitter:card${q}>`), { ...none, twitter: true });
      assert.deepEqual(facts(`<meta content=${q}x${q} name=${q}viewport${q}>`), { ...none, viewport: true });
    }
  });

  it("never from a comment, a script or a look-alike", () => {
    const tags = `<meta property="og:title" content="x"><meta name="twitter:card" content="x"><meta name="viewport" content="x">`;
    assert.deepEqual(facts(`<!-- ${tags} -->`), none);
    assert.deepEqual(facts(`<script>'${tags}'</script>`), none);
    assert.deepEqual(facts(`<meta data-property="og:title" data-name="twitter:card"><input name="viewport">`), none);
  });

  it("the language of the real <html>", () => {
    const lang = (html: string) => readPage(doc("", undefined, html)).lang;
    assert.equal(lang(`<html class=no-js lang=en-GB>`), "en-GB");
    assert.equal(lang(`<html xml:lang='de' data-lang="xx" lang = 'fr'>`), "fr");
    assert.equal(lang(`<html data-lang="xx">`), "");
    assert.equal(lang(`<html>`), "");
    assert.equal(lang(`<!--[if IE 7]><html lang="xx"><![endif]--><!--[if !IE]><!--><html lang="fr"><!--<![endif]-->`), "fr");
  });

  it("the charset of a meta tag, not of a script", () => {
    const charset = (head: string) => readPage(`<head>${head}</head>`).charset;
    assert.equal(charset(`<meta charset=utf-8>`), "utf-8");
    assert.equal(charset(`<meta content='text/html; charset=iso-8859-1' http-equiv=Content-Type>`), "iso-8859-1");
    assert.equal(charset(`<meta http-equiv="content-type" content="text/html; charset=x"><meta charset="utf-8">`), "utf-8");
    assert.equal(charset(`<script charset="utf-8"></script><!-- <meta charset="utf-8"> -->`), null);
  });
});

describe("title, headings, icon", () => {
  it("the first title, on one line", () => {
    const title = (html: string) => readPage(html).title;
    assert.equal(title(`<title data-x="a > b">\n Tom &amp; Jerry&#8217;s\n  Shop </title>`), "Tom & Jerry’s Shop");
    assert.equal(title(`<!-- <title>Old</title> --><script>"<title>No</title>"</script><title>Yes</title><svg><title>Icon</title></svg>`), "Yes");
    assert.equal(title(`<title>Use <b> tags</title>`), "Use <b> tags");
    assert.equal(title(`<title>Never closed`), "");
    assert.equal(title(`<svg><title/></svg><title>Yes</title>`), "Yes");
  });

  it("headings: text only, never from comments or scripts", () => {
    const page = readPage(
      `<h1 class="a > b">It&#8217;s <span>boots</span></h1><h2>How to <em>lace</em></h2><!-- <h2>Hidden</h2> --><script>"<h1>No</h1>"</script><h3>Why&nbsp;wool</h3><h2></h2><h4>Four</h4>`,
    );
    assert.deepEqual([page.h1, page.h2, page.h3], [["It’s boots"], ["How to lace"], ["Why wool"]]);
  });

  it("the next heading ends one left open; one nothing ends is dropped", () => {
    const page = readPage(`<h1>One<h2>Two</h1><p>Text</p><h3>${"Rest of the page ".repeat(50)}`);
    assert.deepEqual([page.h1, page.h2, page.h3], [["One"], ["Two"], []]);
  });

  it("the first icon that has an address", () => {
    assert.equal(readPage(`<link rel="icon"><link href='/i.png?a=1&amp;b=2' rel='shortcut icon'><link rel="apple-touch-icon" href="/a.png">`).icon, "/i.png?a=1&b=2");
  });
});

describe("visibleText", () => {
  it("has no tags, comments, scripts or styles, and decodes entities", () => {
    const html = `<title>T &amp; U</title><p title="a > b">one<!-- <p>hidden > words</p> -->two</p><script>three</script><style>four</style>\n<p>five&nbsp;six &lt;seven&gt;</p>a < b`;
    assert.equal(visibleText(html), "T & U one two five six <seven> a < b");
    assert.equal(countWords(visibleText(html)), 11);
  });

  it("no text at all is empty, with no words", () => {
    for (const html of ["", "  \n ", "<p></p>", "<!-- x -->", "<script>x</script>"]) {
      assert.equal(visibleText(html), "");
      assert.equal(countWords(visibleText(html)), 0);
      assert.equal(firstWords(visibleText(html), 400), "");
    }
  });

  it("firstWords cuts at the limit, not before", () => {
    assert.equal(firstWords("a b c", 2), "a b");
    assert.equal(firstWords("a b c", 3), "a b c");
    assert.equal(firstWords("a b c", 400), "a b c");
  });
});

describe("where the crawler reads a page differently (crawler/extract.py, unchanged)", () => {
  // The crawler compares these words exactly as spelled in its code, so it finds none of the three.
  it("names in any case, as HTML says: the crawler misses these", () => {
    assert.equal(robots(`<meta name="ROBOTS" content="NOINDEX">`), "NOINDEX");
    assert.equal(description(`<meta name="Description" content="Boots">`), "Boots");
    assert.equal(canonical(`<link rel="Canonical" href="/x">`), "/x");
  });
});
