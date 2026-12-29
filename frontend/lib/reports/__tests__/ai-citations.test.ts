// The client report and the CSV pack carry the audit's AI Visibility findings: where AI answers cite the
// site (counts, most-cited pages and folders) under "AI-search readiness", and the scopes' tables as CSV
// files. Addresses stay text; a report without the scopes prints none of it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCsvPack } from "../audit/csvpack";
import { buildDigest } from "../audit/digest";
import { defaultDirections } from "../audit/directions";
import { builtInNarrative } from "../audit/narrative";
import { renderAuditReportHtml } from "../audit/template";
import type { ResolvedBrand } from "../brand/resolve";
import { sampleReport } from "./fixtures";

const brand = { source: "kit", name: "Northwind", logo: null, palette: { primary: "#0b5d4b", secondary: "#475569", accent: "#f2c94c", onPrimary: "#ffffff", primaryText: "#0b5d4b", accentText: "#8a6d00", primaryWash: "#e7f0ee", accentWash: "#fdf8e8" }, heading: { family: null, stack: "sans-serif" }, body: { family: null, stack: "serif" }, fontCss: "", missingFonts: [], preparedBy: "", contact: "", footer: "", madeWith: false } as unknown as ResolvedBrand;
const render = (report: ReturnType<typeof sampleReport>) => {
  const d = buildDigest(report);
  const dir = { ...defaultDirections(), clientName: "Acme" };
  return { d, html: renderAuditReportHtml(d, builtInNarrative(d, dir), brand, { directions: dir, madeAt: "2026-12-05T10:00:00Z" }) };
};

describe("AI citations in the client report", () => {
  it("prints the counts, the most-cited pages and folders inside AI-search readiness", () => {
    const { d, html } = render(sampleReport());
    const a = d.aiCitations!;
    assert.equal(a.mentions, 214);
    assert.deepEqual(a.platforms.map((p) => p.platform), ["google", "chat_gpt"]);
    assert.ok(a.pages.length === 8 && a.pages.every((p) => p.mentions > 0));
    assert.equal(a.sections[0].path, "/products/");
    assert.equal(a.readNotCited, 3);
    const section = /<h2>AI-search readiness<\/h2>[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    for (const s of ["Where AI answers cite the site", "Cited mentions", "Google AI Overviews", "ChatGPT", "Most-cited pages", "Most-cited folders", "/products/", "https://acme-outdoor.example/products/item-1"]) assert.ok(section.includes(s), s);
    assert.ok(!/<a\s/i.test(section), "addresses are text");
  });

  it("keeps a hostile address as text", () => {
    const report = sampleReport();
    report.aiVisibility.scopes!.pages[0].url = `https://evil.example/</style><script>alert(1)</script>`;
    report.aiVisibility.scopes!.sections[0].path = `/<img src=x onerror=alert(2)>/`;
    const { html } = render(report);
    assert.equal((html.match(/<script/gi) ?? []).length, 0);
    assert.ok(!/<img src=x/i.test(html));
    assert.ok(html.includes("&lt;/style&gt;&lt;script&gt;"));
  });

  it("prints nothing about it when the scopes didn't run", () => {
    const report = sampleReport();
    delete report.aiVisibility.scopes;
    const { d, html } = render(report);
    assert.equal(d.aiCitations, null);
    assert.ok(!html.includes("Where AI answers cite the site"));
  });

  it("the CSV pack carries the scopes' tables", () => {
    const names = buildCsvPack(sampleReport()).files.map((f) => f.name);
    for (const n of ["ai-visibility-summary.csv", "ai-pages.csv", "ai-sections.csv", "ai-read-but-not-cited.csv", "ai-prompts-behind-pages.csv"]) assert.ok(names.includes(n), `${n} in ${names.join(", ")}`);
  });
});
