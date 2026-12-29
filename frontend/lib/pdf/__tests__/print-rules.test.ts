// scripts/launcher/print-rules.mjs: what a header or footer may contain, and the page count it shares with
// lib/pdf/pages.ts. The rest of the print service is tested beside it, in scripts/__tests__.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const { COUNT_ONLY_PDF, TRICKY_PDF } = await import("./pdf-fixtures");
const pages = await import("../pages");

const here = path.dirname(fileURLToPath(import.meta.url));
const rules = (await import(pathToFileURL(path.resolve(here, "../../../../scripts/launcher/print-rules.mjs")).href)) as {
  countPdfPages: (pdf: Buffer) => number;
  templateProblem: (html: unknown) => string | null;
};

describe("header/footer templates (templateProblem)", () => {
  it("accepts text that only looks like markup, and links nothing follows while printing", () => {
    for (const html of [
      // Plain text, escaped by the template: these used to fail the whole PDF.
      `<div style="font-size:8px">Growth plan: phase one = audit</div>`,
      `<div>Someone = always on = duty · Learn JavaScript: the basics · src=text href=text</div>`,
      `<a href="https://acme.example">acme.example</a> · <a href="http://acme.example/contact?a=1&amp;b=2">Contact</a>`,
      `<a href="mailto:hello@acme.example">hello@acme.example</a> · <a href=" HTTPS://ACME.EXAMPLE">x</a> · <a href="#top">top</a>`,
      `<img src="data:image/png;base64,iVBORw0KGgo=" alt="Acme" style="height:12px"> Page <span class="pageNumber"></span> of <span class="totalPages"></span>`,
      `<style>.f{color:#555}</style><svg width="8" height="8"><rect width="8" height="8"/></svg><span data-src="x" class="f">x</span>`,
    ]) {
      assert.equal(rules.templateProblem(html), null, html);
    }
  });

  it("still refuses handlers, however the tag is written, and anything that loads", () => {
    const cases: [string, RegExp][] = [
      [`<p onclick="x()">x</p>`, /event handler/],
      [`<IMG SRC="data:," ONERROR="x">`, /event handler/],
      [`<img/src="data:,"/onerror=alert(1)>`, /event handler/], // "/" separates attributes
      [`<img src="data:,"onerror=alert(1)>`, /event handler/], // straight after a quoted value
      [`<img alt="a > b" onerror=alert(1) src="data:,">`, /event handler/], // ">" inside a value
      [`<title><a title="</title><img src=data:, onerror=alert(1)>"></title>`, /event handler/],
      [`<img src="https://evil.example/x.png">`, /outside resource/],
      [`<img src=//evil.example/x.png>`, /outside resource/],
      [`<img src="&#104;ttps://evil.example/x.png">`, /outside resource/],
      [`<img srcset="https://evil.example/x.png 1x">`, /outside resource/],
      [`<svg><image href="https://evil.example/x.png"/></svg>`, /outside resource/], // only <a> may link out
      [`<a href="//evil.example">x</a>`, /outside resource/],
      [`<a href="ftp://evil.example">x</a>`, /outside resource/],
      [`<a href="javascript:alert(1)">x</a>`, /script URL/],
      [`<a href="java\tscript:alert(1)">x</a>`, /script URL/],
      [`<svg><set attributeName="href" to="javascript:alert(1)"/></svg>`, /script URL/],
      [`<div style="background:url(https://evil.example/x.png)">x</div>`, /stylesheet/],
      [`<style>@import "https://evil.example/x.css";</style>`, /stylesheet/],
      [`<script>1</script>`, /element/],
      [`<link rel=stylesheet href="https://evil.example/x.css">`, /element/],
      [`<meta http-equiv=refresh content="0;url=https://evil.example">`, /element/],
    ];
    for (const [html, problem] of cases) assert.match(rules.templateProblem(html) ?? "accepted", problem, html);
  });

  it("refuses markup built to make the check slow, quickly", () => {
    const started = Date.now();
    assert.match(rules.templateProblem("<a".repeat(8000)) ?? "accepted", /more markup/);
    assert.match(rules.templateProblem(`${"<a ".repeat(4000)}x="${"<a".repeat(1900)}`) ?? "accepted", /more markup/);
    assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
  });
});

describe("page count (countPdfPages)", () => {
  it("counts the way lib/pdf/pages.ts does, past report text that spells /Type /Page", () => {
    assert.equal(rules.countPdfPages(TRICKY_PDF), 2);
    assert.equal(rules.countPdfPages(COUNT_ONLY_PDF), 7);
    for (const pdf of [TRICKY_PDF, COUNT_ONLY_PDF]) assert.equal(rules.countPdfPages(pdf), pages.countPdfPages(pdf));
  });
});
