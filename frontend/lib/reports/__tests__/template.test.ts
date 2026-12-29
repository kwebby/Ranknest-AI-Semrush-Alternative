// The client report document (lib/reports/audit/template): what it lets through when the crawl,
// the AI, the user and the brand all hand it hostile text, and the structure it promises
// (sections by depth, numbering, paged media).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDigest } from "../audit/digest";
import { defaultDirections, type ReportDirections } from "../audit/directions";
import { builtInNarrative, type AuditNarrative } from "../audit/narrative";
import { cssString, esc, renderAuditReportHtml } from "../audit/template";
import { contrast } from "../brand/color";
import type { ResolvedBrand } from "../brand/resolve";
import { previousReport, sampleReport } from "./fixtures";

const EVIL = `</style><script>alert(1)</script><img src=x onerror=alert(2)>"'&`;

function brand(o: Partial<ResolvedBrand> = {}): ResolvedBrand {
  return {
    source: "kit",
    name: "Northwind Digital",
    logo: null,
    palette: {
      primary: "#0b5d4b",
      secondary: "#475569",
      accent: "#f2c94c",
      onPrimary: "#ffffff",
      primaryText: "#0b5d4b",
      accentText: "#8a6d00",
      primaryWash: "#e7f0ee",
      accentWash: "#fdf8e8",
    },
    heading: { family: null, stack: '"Manrope", -apple-system, sans-serif' },
    body: { family: null, stack: "Georgia, serif" },
    fontCss: "",
    missingFonts: [],
    preparedBy: "Jane Doe, Head of SEO",
    contact: "jane@northwind.example",
    footer: "Confidential",
    madeWith: false,
    ...o,
  };
}

const dir = (o: Partial<ReportDirections> = {}): ReportDirections => ({ ...defaultDirections(), clientName: "Acme Outdoor Ltd", ...o });

function render(o: { report?: ReturnType<typeof sampleReport>; brand?: Partial<ResolvedBrand>; dir?: Partial<ReportDirections>; narrative?: (n: AuditNarrative) => AuditNarrative; previous?: boolean; coverOnly?: boolean } = {}) {
  const report = o.report ?? sampleReport();
  const prev = o.previous ? previousReport(report) : null;
  const d = buildDigest(report, { previous: prev ? { savedAt: prev.generatedAt, report: prev } : null });
  const directions = dir(o.dir);
  let n = builtInNarrative(d, directions);
  if (o.narrative) n = o.narrative(n);
  return renderAuditReportHtml(d, n, brand(o.brand), { directions, madeAt: "2026-10-06T10:00:00Z", coverOnly: o.coverOnly });
}

/** The tags and attributes a hostile string could have planted, and everything that would load. */
function assertInert(html: string): void {
  assert.equal((html.match(/<script/gi) ?? []).length, 0, "no <script>");
  assert.equal((html.match(/<style/gi) ?? []).length, 1, "one <style>");
  assert.equal((html.match(/<\/style/gi) ?? []).length, 1, "one </style>, its own");
  assert.equal((html.match(/<title/gi) ?? []).length, 1);
  assert.equal((html.match(/<\/title/gi) ?? []).length, 1);
  for (const tag of html.match(/<[a-z][^>]*>/gi) ?? []) {
    assert.ok(!/\son[a-z]+\s*=/i.test(tag), `no event handler: ${tag.slice(0, 80)}`);
    assert.ok(!/\s(?:href|action|formaction|srcset|background)\s*=/i.test(tag), `no link or loader: ${tag.slice(0, 80)}`);
    const src = /\ssrc="([^"]*)"/.exec(tag)?.[1];
    if (src !== undefined) assert.match(src, /^data:image\//, "images only as data: URIs");
  }
  assert.ok(!/<(?:iframe|object|embed|link|meta http-equiv|base|form|svg[^>]*onload)/i.test(html));
  // The style sheet with its string literals taken out: what is left is rules, and none may load.
  const css = (/<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "").replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  assert.ok(!/@import|url\(\s*["']?(?!data:)|expression\(|behavior:/i.test(css), "nothing loads from CSS");
  assert.ok(!/javascript:/i.test(html.replace(/javascript:alert/g, "")));
}

describe("renderAuditReportHtml: hostile text", () => {
  it("crawled titles and URLs, the client's name and the AI's words stay text", () => {
    const report = sampleReport(`evil.example`);
    report.target = `evil.example${EVIL}`;
    report.hints = report.hints.map((h, i) => (i < 4 ? { ...h, label: `${EVIL} ${h.label}`, why: EVIL, how: EVIL, sample: [`https://evil.example/${EVIL}`, `https://evil.example/</style>`] } : h));
    report.cwv = report.cwv.map((c) => ({ ...c, url: `https://evil.example/${EVIL}` }));
    report.aiBots = report.aiBots.map((b) => ({ ...b, bot: EVIL, vendor: EVIL }));
    report.categories = report.categories.map((c) => ({ ...c, label: EVIL }));
    const html = render({
      report,
      dir: { clientName: EVIL, depth: "full" },
      narrative: (n) => ({
        ...n,
        executiveSummary: `${EVIL}\n\n${EVIL}`,
        geoSummary: EVIL,
        performanceSummary: EVIL,
        closing: EVIL,
        keyFindings: n.keyFindings.map((f) => ({ ...f, title: EVIL, whyItMatters: EVIL, fix: EVIL })),
        roadmap: { now: [{ action: EVIL, hintId: n.keyFindings[0].hintId }], next: [{ action: EVIL, hintId: null }], later: [] },
        labels: { executiveSummary: EVIL, keyFindings: EVIL, pageWord: EVIL, pageOf: EVIL },
      }),
    });
    assertInert(html);
    assert.ok(html.includes("&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;"), "the text itself is kept, escaped");
    assert.ok(html.includes("https://evil.example/&lt;/style&gt;"));
    assert.ok(html.includes("&quot;&#39;&amp;"));
  });

  it("the brand's words land in the page margins as CSS strings no parser can end", () => {
    const html = render({ brand: { name: EVIL, footer: `${EVIL}\n\\" }; @import "x"; body{`, preparedBy: EVIL, contact: EVIL, madeWith: true }, dir: { clientName: EVIL } });
    assertInert(html);
    const page = /@page \{[\s\S]*?\n\}/.exec(html)?.[0] ?? "";
    assert.match(page, /@bottom-left \{ content: "\\3c \\2f style\\3e /);
    assert.ok(!page.includes("<"), "no markup anywhere in the page rules");
    for (const m of page.matchAll(/content: ("(?:[^"\\]|\\.)*")/g)) {
      assert.ok(!/[<>'\n]/.test(m[1]), `margin text is escaped: ${m[1].slice(0, 60)}`);
    }
  });

  it("a logo that is not a data: image, fonts that would load or close the style, colours that are not colours: dropped", () => {
    const html = render({
      brand: {
        logo: "https://evil.example/logo.png",
        fontCss: `@font-face{font-family:"X";src:url(https://evil.example/x.woff2)}</style><script>alert(1)</script>`,
        palette: { ...brand().palette, primary: "red;}body{background:url(https://evil.example/)", accent: "#zzzzzz" },
        heading: { family: null, stack: `"X"; } body { background: url(https://evil.example/) ` },
      },
    });
    assertInert(html);
    assert.ok(!html.includes("evil.example/logo.png"));
    assert.ok(!html.includes("evil.example/x.woff2"));
    assert.match(html, /--primary: #1e293b;/, "an unusable primary falls back to slate");
    const svgLogo = render({ brand: { logo: `data:image/svg+xml;base64,${Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64")}` } });
    assert.match(svgLogo, /<img class="cover-logo" src="data:image\/svg\+xml;base64,/);
    const badData = render({ brand: { logo: `data:text/html;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}` } });
    assert.ok(!badData.includes('<img class="cover-logo"'));
    assert.match(badData, /<div class="cover-wordmark">Northwind Digital<\/div>/, "the name stands in for a logo it cannot use");
    // Embedded fonts pass only as data:font/woff2 @font-face rules.
    const ok = `@font-face{font-family:"Inter";font-style:normal;font-weight:400;font-display:block;src:url(data:font/woff2;base64,d09GMgABAAAA) format("woff2");unicode-range:U+0000-00FF;}`;
    assert.ok(render({ brand: { fontCss: ok } }).includes(ok));
  });

  it("esc and cssString", () => {
    assert.equal(esc(`<a href="x">'&'</a>\u0000`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    assert.equal(cssString(`a"b\\c</style>\nd`), `"a\\22 b\\5c c\\3c \\2f style\\3e  d"`);
    assert.equal(cssString("Page 1 of 2 · Acme (UK)"), `"Page 1 of 2 · Acme (UK)"`);
  });
});

describe("renderAuditReportHtml: structure", () => {
  const sections = (html: string) => [...html.matchAll(/<div class="sec-num">(\d+)<\/div><h2>([^<]+)<\/h2>/g)].map((m) => `${m[1]} ${m[2]}`);

  it("standard: cover, summary, findings, AI search, performance, roadmap — numbered in order", () => {
    const report = sampleReport();
    report.hints = report.hints.map((h) => (h.id === "title-duplicate" ? { ...h, count: 30 } : h));
    const html = render({ report });
    assert.deepEqual(sections(html), ["01 Executive summary", "02 Key findings", "03 AI-search readiness", "04 Performance", "05 Roadmap"]);
    assert.equal((html.match(/<article class="finding">/g) ?? []).length, 6);
    assert.match(html, /<section class="cover">/);
    assert.match(html, /<h1 class="cover-domain"[^>]*>acme-outdoor\.example<\/h1>/);
    assert.match(html, /Prepared for<\/div><div class="fact-v">Acme Outdoor Ltd/);
    assert.match(html, /<div class="fact-v">6 October 2026<\/div>/);
    // Sample URLs of a finding are listed as text, with how many of how many when there are more.
    assert.match(html, /<div class="lbl">Affected pages · 4 of 30<\/div><ul>(?:<li>https:\/\/acme-outdoor\.example\/[^<]+<\/li>){4}<\/ul>/);
    assert.match(html, /<html lang="en">/);
  });

  it("paged media: page size, running header and footer in the margin boxes, page n of N", () => {
    const a4 = render({ brand: { footer: "Confidential", madeWith: true } });
    assert.match(a4, /@page \{ size: A4; margin: 21mm 17mm 19mm 17mm;/);
    assert.match(a4, /@top-left \{ content: "acme-outdoor\.example  ·  Website audit";/);
    assert.match(a4, /@top-right \{ content: "Prepared for Acme Outdoor Ltd";/);
    assert.match(a4, /@bottom-left \{ content: "Confidential  ·  Made with RanknestAI";/);
    assert.match(a4, /@bottom-right \{ content: "Page " counter\(page\) " of " counter\(pages\);/);
    assert.match(a4, /@page cover \{ margin: 0;/);
    assert.match(a4, /\.cover \{ page: cover;[^}]*height: 297mm;/);
    const letter = render({ dir: { pageSize: "Letter" }, brand: { madeWith: false, footer: "" } });
    assert.match(letter, /@page \{ size: letter;/);
    assert.match(letter, /height: 279\.4mm/);
    assert.match(letter, /@bottom-left \{ content: "Jane Doe, Head of SEO";/, "the footer falls back to who prepared it");
  });

  it("a finding names its rule under What we found only when the heading does not already", () => {
    assert.equal((render().match(/<p class="f-what">/g) ?? []).length, 0, "built-in titles are the rule names");
    const written = render({ narrative: (n) => ({ ...n, keyFindings: n.keyFindings.map((f, i) => (i === 0 ? { ...f, title: "AI assistants cannot read the site" } : f)) }) });
    assert.equal((written.match(/<p class="f-what">/g) ?? []).length, 1);
  });

  it("the secondary colour shows: supporting text and table rules, darkened only as far as it must be", () => {
    const slate = render();
    assert.match(slate, /--secondary-text: #475569; --secondary-rule: #475569;/, "a readable secondary is used as it is");
    assert.match(slate, /\.cover-sub \{[^}]*color: var\(--secondary-text\)/);
    assert.match(slate, /\.sec-intro \{[^}]*color: var\(--secondary-text\)/);
    assert.match(slate, /\.tbl th \{[^}]*border-bottom: \.4mm solid var\(--secondary-rule\)/);
    const pale = render({ brand: { palette: { ...brand().palette, secondary: "#f2c94c" } } });
    const text = /--secondary-text: (#[0-9a-f]{6});/.exec(pale)?.[1] as string;
    const rule = /--secondary-rule: (#[0-9a-f]{6});/.exec(pale)?.[1] as string;
    assert.ok(text && rule && text !== "#f2c94c" && rule !== "#f2c94c", "a pale secondary is darkened");
    assert.ok(contrast(text, "#ffffff") >= 4.5 && contrast(rule, "#ffffff") >= 3);
    assert.match(render({ brand: { palette: { ...brand().palette, secondary: "blue;}x{" } } }), /--secondary-text: #475569;/, "not a colour: slate");
  });

  it("summary: two compact sections; full: everything plus the appendix with every issue", () => {
    const summary = render({ dir: { depth: "summary" } });
    assert.deepEqual(sections(summary), ["01 Executive summary", "02 Key findings", "03 Roadmap"]);
    assert.equal((summary.match(/<article class="finding compact">/g) ?? []).length, 4);
    assert.ok(!summary.includes("Affected pages"), "no URL lists in the summary");

    const report = sampleReport();
    const full = render({ report, dir: { depth: "full" } });
    assert.deepEqual(sections(full).at(-1), "06 Appendix · All issues");
    assert.equal((full.match(/<article class="finding">/g) ?? []).length, 8);
    const rows = /<table class="tbl issues">[\s\S]*?<\/table>/.exec(full)?.[0] ?? "";
    assert.equal((rows.match(/<tr>/g) ?? []).length, report.hints.length + 1, "every issue, plus the header");
    assert.match(full, /<dt>Rendering<\/dt><dd>JavaScript rendered in a headless browser<\/dd>/);

    const appendix = render({ dir: { depth: "standard", appendix: true } });
    assert.deepEqual(sections(appendix).at(-1), "06 Appendix · All issues");
  });

  it("comparison shows the change only when asked and a previous run exists", () => {
    const compared = render({ previous: true, dir: { compare: true } });
    assert.match(compared, /<span class="delta pos"><span aria-hidden="true">↑<\/span> \+9<\/span>/);
    assert.match(compared, /Fixed since the last audit/);
    assert.match(compared, /Mixed content on checkout pages/);
    assert.match(compared, /New since the last audit/);
    const off = render({ previous: true, dir: { compare: false } });
    assert.ok(!off.includes('class="delta'));
    assert.ok(!off.includes("Fixed since the last audit"));
    const none = render({ previous: false, dir: { compare: true } });
    assert.ok(!none.includes('class="delta'));
  });

  // Page breaks and page budgets. The classes are what the print stylesheet breaks pages on, for every
  // depth, on A4 and Letter.
  it("the summary, findings and appendix open a page; the shorter sections follow when they fit whole", () => {
    const html = render({ dir: { depth: "full" } });
    const opens = [...html.matchAll(/<section class="([^"]+)">\n<header class="sec-head"><div class="sec-num">\d+<\/div><h2>([^<]+)<\/h2>/g)].map((m) => `${m[2]}: ${m[1]}`);
    assert.deepEqual(opens, [
      "Executive summary: section",
      "Key findings: section",
      "AI-search readiness: section flow",
      "Performance: section flow",
      "Roadmap: section flow",
      "Appendix · All issues: section",
    ]);
    assert.match(html, /\.section \{ break-before: page; \}/);
    assert.match(html, /\.section\.flow \{ break-before: auto; break-inside: avoid;/);
    const summary = render({ dir: { depth: "summary" } });
    assert.match(summary, /<section class="section flow compact-section">\n<header class="sec-head"><div class="sec-num">03<\/div><h2>Roadmap/);
  });

  it("the summary page: what was fixed sits under the AI-search column, four at most; a long summary sets smaller", () => {
    const report = sampleReport();
    const prev = previousReport(report);
    const gone = ["a", "b", "c", "d", "e", "f"].map((k) => ({ ...report.hints[0], id: `gone-${k}`, label: `Gone ${k}`, count: 2 }));
    const d = buildDigest(report, { previous: { savedAt: prev.generatedAt, report: { ...prev, hints: [...prev.hints, ...gone] } } });
    const directions = dir({ compare: true });
    const n = builtInNarrative(d, directions);
    const html = renderAuditReportHtml(d, n, brand(), { directions, madeAt: "2026-10-06T10:00:00Z" });
    const geoCol = /<div class="cat-col"><div class="lbl">AI-search \(GEO\) categories<\/div>[\s\S]*?<\/div>\n<\/div>\n<\/section>/.exec(html)?.[0] ?? "";
    assert.match(geoCol, /<div class="fixed keep"><div class="lbl">Fixed since the last audit<\/div>/, "inside the GEO column");
    assert.equal((geoCol.match(/<li>/g) ?? []).length, 4);
    assert.match(geoCol, /<div class="fixed-more">\+ 3 more<\/div>/, "seven fixed: four listed, three counted");
    assert.match(html, /<div class="lead">/);
    const long = renderAuditReportHtml(d, { ...n, executiveSummary: `${"A sentence about the site. ".repeat(40)}` }, brand(), { directions, madeAt: "2026-10-06T10:00:00Z" });
    assert.match(long, /<div class="lead dense">/);
    assert.match(long, /\.lead\.dense p \{ font-size: 9\.4pt;/);
  });

  it("summary cards keep every line at full width; its roadmap points at the finding only", () => {
    const html = render({ dir: { depth: "summary" } });
    const card = /<article class="finding compact">[\s\S]*?<\/article>/.exec(html)?.[0] ?? "";
    assert.match(card, /<div class="f-head"><span class="f-num">1<\/span><h3>[^<]+<\/h3><\/div>/, "the number beside the title only");
    assert.match(card, /<div class="f-tags"><span class="sev sev-\w+">[^<]+<\/span><span class="tag">[^<]+<\/span><span class="f-reach">/);
    assert.match(card, /<div class="f-tags f-meters"><span class="meter">Impact /);
    assert.ok(!card.includes("of the pages checked"), "the short reach: “4 pages · 10%”");
    const roadmap = /<div class="roadmap keep">[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    assert.match(roadmap, / <span class="rm-ref">#1<\/span><\/div><\/li>/);
    assert.ok(!roadmap.includes('<div class="rm-ref">'), "no reach line under each step");
    const standard = render();
    assert.match(standard, /<div class="rm-ref">#1 · /, "the full roadmap keeps it");
  });

  it("AI search: the crawler table full width, llms.txt on one line, the GEO scores not repeated", () => {
    const html = render();
    assert.match(html, /<table class="tbl bots"><thead>/);
    assert.match(html, /<td class="strong bot">[^<]+(?: <span class="crit">Critical<\/span>)?<\/td>/);
    assert.match(html, /<div class="panel llms keep"><div class="lbl">llms\.txt<\/div><div class="checks">(?:<div class="check">[\s\S]*?<\/div>){3}<\/div><\/div>/);
    assert.equal((html.match(/AI-search \(GEO\) categories/g) ?? []).length, 1, "on the summary page only");
    assert.match(html, /\.crit \{[^}]*color: #374151;/, "“Critical” is not painted in the brand's accent");
  });

  it("Core Web Vitals: every figure right-aligned under its right-aligned header", () => {
    const html = render();
    const table = /<table class="tbl cwv">[\s\S]*?<\/table>/.exec(html)?.[0] ?? "";
    assert.ok(table, "the table is there");
    const row = /<tbody><tr>([\s\S]*?)<\/tr>/.exec(table)?.[1] ?? "";
    const cells = row.match(/<td[^>]*>/g) ?? [];
    assert.equal(cells.length, 5);
    assert.equal(cells[0], '<td class="url">');
    for (const c of cells.slice(1)) assert.match(c, /^<td class="num(?: muted)?">$/);
  });

  it("a site with nothing to fix: no empty findings section, numbering stays continuous", () => {
    const clean = sampleReport("clean.example", { hints: [], counts: { errors: 0, warnings: 0, notices: 0 }, cwv: [] });
    const html = render({ report: clean });
    assert.deepEqual(sections(html), ["01 Executive summary", "02 AI-search readiness", "03 Roadmap"]);
    assert.ok(!html.includes('class="roadmap keep"'), "no empty columns");
  });

  it("translated labels and the language attribute; cover only for the Settings preview", () => {
    const es = render({ dir: { language: "Spanish" }, narrative: (n) => ({ ...n, labels: { executiveSummary: "Resumen ejecutivo", pageWord: "Página", pageOf: "de" } }) });
    assert.match(es, /<html lang="es">/);
    assert.match(es, /<h2>Resumen ejecutivo<\/h2>/);
    assert.match(es, /content: "P\\e1 gina " counter\(page\) " de " counter\(pages\)/);
    assert.match(es, /6 de octubre de 2026/);
    const cover = render({ coverOnly: true });
    assert.match(cover, /<section class="cover">/);
    assert.ok(!cover.includes("<main"));
  });
});
