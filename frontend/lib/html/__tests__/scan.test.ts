// lib/html/scan: the one-pass tokenizer under every page reader, and the entity decoder. Pure.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attr, decodeEntities, hasWord, scanHtml, type HtmlOpenTag } from "../scan";

/** The tokens as short strings: "<p", "</p", "text:…", "raw script:…". */
const scan = (html: string): string[] =>
  [...scanHtml(html)].map((t) =>
    t.type === "open" ? `<${t.name}` : t.type === "close" ? `</${t.name}` : `${t.type === "raw" ? `raw ${t.name}` : "text"}:${html.slice(t.start, t.end)}`,
  );
const first = (html: string): HtmlOpenTag => [...scanHtml(html)].find((t): t is HtmlOpenTag => t.type === "open")!;
const attrsOf = (html: string): Record<string, string | null> => {
  const tag = first(html);
  return Object.fromEntries([...tag.attrs.keys()].map((name) => [name, attr(tag, name)]));
};

describe("attributes", () => {
  const cases: [string, string, Record<string, string>][] = [
    ["an apostrophe inside double quotes", `<a t="it's">`, { t: "it's" }],
    ["double quotes inside single quotes", `<a t='say "hi"'>`, { t: 'say "hi"' }],
    ["a > inside a value", `<a t="1 > 0" u=x>`, { t: "1 > 0", u: "x" }],
    ["no quotes", `<a t=one u=two>`, { t: "one", u: "two" }],
    ["no quotes, with quotes and = inside", `<a t=it's u=a=b>`, { t: "it's", u: "a=b" }],
    ["no quotes, ending in /", `<a href=/x/>`, { href: "/x/" }],
    ["spaces and line breaks around =", `<a t = "one"\n\tu\n=\n'two'  >`, { t: "one", u: "two" }],
    ["no space between attributes", `<a t="one"u='two'v=three>`, { t: "one", u: "two", v: "three" }],
    ["a slash between attributes", `<a/t="one"/u="two"/>`, { t: "one", u: "two" }],
    ["no value, and an empty one", `<img alt src="">`, { alt: "", src: "" }],
    ["= with nothing after it", `<a t=>`, { t: "" }],
    ["upper-case names, values kept as they are", `<A HREF="/X" Title=Y>`, { href: "/X", title: "Y" }],
    ["the first of a repeated attribute", `<a t="one" T="two">`, { t: "one" }],
    ["names that only look alike", `<a data-t="no" t-x="no" t="yes">`, { "data-t": "no", "t-x": "no", t: "yes" }],
    ["line breaks inside a value, as \\n", `<a t="one\r\ntwo\rthree\nfour">`, { t: "one\ntwo\nthree\nfour" }],
    ["entities", `<a t="&quot;a&quot; &amp; &#39;b&#x27;">`, { t: `"a" & 'b'` }],
  ];
  for (const [name, html, expected] of cases) it(name, () => assert.deepEqual(attrsOf(html), expected));

  it("tells a missing attribute from an empty one", () => {
    assert.equal(attr(first(`<img alt="">`), "alt"), "");
    assert.equal(attr(first(`<img>`), "alt"), null);
  });

  it("names every object inherits are just names", () => {
    assert.deepEqual(scan("<constructor constructor=1></constructor>"), ["<constructor", "</constructor"]);
    assert.equal(attr(first("<a>"), "constructor"), null);
    assert.equal(attr(first("<a __proto__=x>"), "__proto__"), "x");
  });

  it("hasWord matches whole words, in any case", () => {
    assert.ok(hasWord("shortlink\tCANONICAL", "canonical"));
    for (const rel of ["not-canonical", "canonicalx", "", null]) assert.ok(!hasWord(rel, "canonical"));
  });
});

describe("what is and isn't a tag", () => {
  const cases: [string, string, string[]][] = [
    ["text around tags", `a<p>b</p>c`, ["text:a", "<p", "text:b", "</p", "text:c"]],
    ["a < that starts nothing is text", `1 < 2 <3 <`, ["text:1 < 2 <3 <"]],
    ["comments", `a<!-- <p> -- > -->b<!---->c<!-->d<!--->e<!-- x --!>f`, ["text:a", "text:b", "text:c", "text:d", "text:e", "text:f"]],
    ["a comment nothing closes", `a<!-- <p>b</p>`, ["text:a"]],
    ["doctype, processing instruction, stray end", `<!doctype html><?xml version="1"?></ p></>x`, ["text:x"]],
    ["a script's content", `<script>if (a<b) '<p>'; "</p>"</script><p>`, [`raw script:if (a<b) '<p>'; "</p>"`, "</script", "<p"]],
    ["only its own end tag closes a script", `<script></scripts></style></SCRIPT ><p>`, ["raw script:</scripts></style>", "</script", "<p"]],
    ["<script> inside a script's comment takes the next </script>", `<script><!-- <script></script><p> --></script><b>`, ["raw script:<!-- <script></script><p> -->", "</script", "<b"]],
    ["a script's comment without one does not", `<script><!-- <p> </script><b>`, ["raw script:<!-- <p> ", "</script", "<b"]],
    ["<!--> in a script opens nothing", `<script><!--><script></script><b>`, ["raw script:<!--><script>", "</script", "<b"]],
    ["styles and iframes", `<style>a{}<p></style><iframe><p></iframe>`, ["raw style:a{}<p>", "</style", "raw iframe:<p>", "</iframe"]],
    ["a title's and a textarea's content is text", `<title>a <b> c</title><textarea><meta></textarea>`, ["text:a <b> c", "</title", "text:<meta>", "</textarea"]],
    ["noscript's content is markup", `<noscript><img></noscript>`, ["<img", "</noscript"]],
    ["self-closing title and style in an svg", `<svg><title/><style/><path></svg><p>`, ["<title", "<style", "<path", "</svg", "<p"]],
    ["an unclosed script, a page cut inside a tag", `<b><script>x`, ["raw script:x"]],
    ["a page cut inside a value", `<b>x<a href="y>z</a>`, ["text:x"]],
  ];
  for (const [name, html, expected] of cases) {
    it(name, () => {
      // The opening tags the case is wrapped in aren't the point of it.
      const got = scan(html);
      const missing = expected.filter((e) => !got.includes(e));
      assert.deepEqual(missing, [], `got ${JSON.stringify(got)}`);
      const extra = got.filter((g) => !expected.includes(g) && !/^<(script|style|iframe|title|textarea|noscript|svg|b)$/.test(g));
      assert.deepEqual(extra, [], `got ${JSON.stringify(got)}`);
    });
  }

  it("offsets cover the whole tag", () => {
    const html = `x<a href="1>2">y</a >z`;
    assert.deepEqual([...scanHtml(html)].map((t) => html.slice(t.start, t.end)), ["x", `<a href="1>2">`, "y", "</a >", "z"]);
  });

  it("two scans at once don't disturb each other", () => {
    const a = "<!-- 1 --><script>x</script><p>a";
    const b = "<script>yy</script><!-- 2 --><title>b</title>";
    const one = scanHtml(a);
    const two = scanHtml(b);
    const got: [string[], string[]] = [[], []];
    for (let i = 0; i < 8; i++) {
      const x = one.next();
      const y = two.next();
      if (!x.done) got[0].push(a.slice(x.value.start, x.value.end));
      if (!y.done) got[1].push(b.slice(y.value.start, y.value.end));
    }
    assert.deepEqual(got[0], [...scanHtml(a)].map((t) => a.slice(t.start, t.end)));
    assert.deepEqual(got[1], [...scanHtml(b)].map((t) => b.slice(t.start, t.end)));
  });
});

describe("decodeEntities", () => {
  const cases: [string, string][] = [
    ["&quot;&#39;&amp;&lt;&gt;&apos;", `"'&<>'`],
    ["&#x27;&#X27;&#039;&#39", "''''"],
    ["&rsquo;&ldquo;&hellip;&mdash;&euro;&eacute;&Eacute;&nbsp;.", "’“…—€éÉ ."],
    ["&#8217;&#x1F600;", "’😀"],
    // Old pages number their quotes and dashes the Windows way.
    ["&#146;&#150;&#128;", "’–€"],
    ["&#0;&#xD800;&#x110000;&#99999999999999999999;", "����"],
    // Once, not twice: the page shows the characters &quot; here.
    ["&amp;quot; &amp;amp; &amp;#39;", "&quot; &amp; &#39;"],
    ["&bogus; & && &; &# &#x; &#xZ; 100% &", "&bogus; & && &; &# &#x; &#xZ; 100% &"],
    ["?a=1&copy=2&lang=en&amp=3", "?a=1&copy=2&lang=en&amp=3"],
    ["&notify &ampx AT&amp T &copy", "&notify &ampx AT& T ©"],
    ["no references", "no references"],
  ];
  for (const [text, expected] of cases) it(JSON.stringify(text), () => assert.equal(decodeEntities(text), expected));
});
