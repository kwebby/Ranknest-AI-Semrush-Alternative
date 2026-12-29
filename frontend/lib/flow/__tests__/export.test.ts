// POST /api/flow/export as HTML . The document's words and links can come from
// pages a research run read, and the HTML export is what the PDF is printed from: a `"` in a link's
// URL used to end the href and start an attribute of its own (`…ref"/autofocus/onfocus=…`), and the
// print copy was written into a same-origin window, where that ran as the app. Now: quotes are
// escaped, a link's URL may hold no quote, space or angle bracket, only http(s), mailto and
// relative links become <a>, and the file carries a no-script CSP (it is printed from a sandboxed
// frame, components/flow/docActions printHtml). Pure: no database, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";

const route = await import("../../../app/api/flow/export/route");

async function exportHtml(markdown: string, title = "Doc"): Promise<string> {
  const req = new NextRequest("http://127.0.0.1:7171/api/flow/export", {
    method: "POST",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json" },
    body: JSON.stringify({ markdown, title, format: "html" }),
  });
  const res = await route.POST(req);
  assert.equal(res.status, 200);
  return res.text();
}

/** Every attribute of every <a> in `html`, as written. */
const anchors = (html: string) => [...html.matchAll(/<a\b([^>]*)>/g)].map((m) => m[1]);

describe("the HTML export of a Flow document", () => {
  it("a saved toggle is exported as its title and what's in it, never as tags", async () => {
    const md = "Before\n\n<details>\n<summary>Sizes &amp; fit</summary>\n\nInside **bold**\n\n  ```\n  <details>\n  ```\n\n</details>\n\nAfter";
    const body = (await exportHtml(md)).split("<body>")[1];
    assert.doesNotMatch(body, /&lt;\/?(?:details|summary)&gt;(?![\s\S]*<\/pre>)|<\/?(?:details|summary)>/, "no tags outside the code");
    assert.match(body, /<strong>Sizes &amp; fit<\/strong>/);
    assert.match(body, /<strong>bold<\/strong>/);
    assert.match(body, /Before/);
    assert.match(body, /After/);
  });

  it("the reviewer's vector: a quote in a link's URL stays inside the href", async () => {
    // fixtures.py /quote: a competitor article whose link carries a double quote.
    const md = "For details read the [full study](https://example.org/ref\"/autofocus/tabindex=0/onfocus=setTimeout`document.title='PWNED'`) that backs it.";
    const html = await exportHtml(md);
    for (const attrs of anchors(html)) {
      assert.match(attrs, /^ href="[^"]*"$/, `one attribute, quoted whole: ${attrs}`);
      assert.doesNotMatch(attrs, /onfocus|autofocus=|tabindex=/i);
    }
    assert.doesNotMatch(html, /<a [^>]*onfocus/i);
    assert.ok(!/ref"\//.test(html), "no raw quote from the document reaches the markup");
  });

  it("a quote anywhere in the text is escaped, in titles too", async () => {
    const html = await exportHtml(`# He said "hi" & <b>left</b>\n\nIt's 'quoted'.`, `Title "with" <quotes>`);
    assert.match(html, /<h1>He said &quot;hi&quot; &amp; &lt;b&gt;left&lt;\/b&gt;<\/h1>/);
    assert.match(html, /<p>It&#39;s &#39;quoted&#39;\.<\/p>/);
    assert.match(html, /<title>Title &quot;with&quot; &lt;quotes&gt;<\/title>/);
  });

  it("http(s), mailto and relative links become links; javascript:, data: and the like stay text", async () => {
    const html = await exportHtml(
      [
        "[a](https://example.com/x?a=1&b=2)",
        "[b](mailto:me@example.com)",
        "[c](/library/item/12)",
        "[d](#section)",
        "[e](javascript:alert(1))",
        "[f](JaVaScRiPt:alert(1))",
        "[g](data:text/html,<script>alert(1)</script>)",
        "[h](vbscript:msgbox)",
      ].join("\n\n"),
    );
    assert.deepEqual(anchors(html), [' href="https://example.com/x?a=1&amp;b=2"', ' href="mailto:me@example.com"', ' href="/library/item/12"', ' href="#section"']);
    assert.doesNotMatch(html, /href="(?:javascript|data|vbscript):/i);
    assert.match(html, /\[e\]\(javascript:alert\(1\)\)/, "left as the text it was");
  });

  it("the file says no script may run in it, before anything else in its head", async () => {
    const html = await exportHtml("Hello");
    assert.match(html, /^<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/);
  });
});

describe("the print path (components/flow/docActions)", () => {
  it("prints from a sandboxed frame without scripts, never a same-origin window written into", async () => {
    const { readFileSync } = await import("node:fs");
    // The code, not its comments (which say what it used to do).
    const code = (file: string) =>
      readFileSync(new URL(file, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
    const src = code("../../../components/flow/docActions.ts");
    const flowApp = code("../../../components/flow/FlowApp.tsx");
    for (const [name, code] of [["docActions", src], ["FlowApp", flowApp]] as const) {
      assert.doesNotMatch(code, /document\.write\(/, `${name} writes no document`);
      assert.doesNotMatch(code, /window\.open\(/, `${name} opens no window`);
    }
    assert.match(src, /setAttribute\("sandbox", "allow-same-origin allow-modals"\)/);
    assert.doesNotMatch(src, /allow-scripts/);
    // A social post's image goes along: still the one sandboxed exportDocument, no other path.
    assert.match(flowApp, /exportDocument\(\{ markdown: data\.markdown, title: data\.title, format, image \}\)/);
    assert.equal(flowApp.match(/exportDocument\(/g)?.length, 1, "FlowApp exports through exportDocument only");
  });
});
