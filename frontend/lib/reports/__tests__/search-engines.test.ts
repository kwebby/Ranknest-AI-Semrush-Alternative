// The client report's Search engines section: Google's and Bing's clicks and impressions, Bing's share
// and a few sentences worked out from the numbers, printed only when the audited site's own property
// has Bing connected (generate.ts asks; the template prints what the digest holds), as text, never
// links. Without Bing, or when anything goes wrong, the report is exactly as it was.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuditRunDetail } from "@/lib/audit/runs";
import { buildDigest, type SearchEnginesDigest } from "../audit/digest";
import { defaultDirections, type ReportDirections } from "../audit/directions";
import { auditedProperty, prepareAuditReport, searchEnginesFromApp } from "../audit/generate";
import { REPORT_LABELS } from "../audit/labels";
import { builtInNarrative } from "../audit/narrative";
import { renderAuditReportHtml } from "../audit/template";
import type { ResolvedBrand } from "../brand/resolve";
import { sampleReport } from "./fixtures";

const brand = { source: "plain", name: "", logo: null, palette: { primary: "#0b5d4b", secondary: "#475569", accent: "#f2c94c", onPrimary: "#ffffff", primaryText: "#0b5d4b", accentText: "#8a6d00", primaryWash: "#e7f0ee", accentWash: "#fdf8e8" }, heading: { family: null, stack: "sans-serif" }, body: { family: null, stack: "serif" }, fontCss: "", missingFonts: [], preparedBy: "", contact: "", footer: "", madeWith: false } as unknown as ResolvedBrand;

const ENGINES: SearchEnginesDigest = {
  google: { clicks: 18420, impressions: 642900 },
  bing: { clicks: 1320, impressions: 64782 },
  bingShare: 6.69,
  window: "Google: 28 days to 2 Dec · Bing: 4 weeks to 27 Nov",
  sentences: [
    "Bing brought 1,320 of 19,740 search clicks (6.7%), the same share as the 28 days before.",
    "9 queries rank in Bing's top 3 but below 10 on Google: Bing likes these pages; check what Google is missing.",
  ],
};

function render(engines: SearchEnginesDigest | null, dir: Partial<ReportDirections> = {}) {
  const d = buildDigest(sampleReport());
  if (engines) d.searchEngines = engines;
  const directions = { ...defaultDirections(), clientName: "Acme", ...dir };
  return renderAuditReportHtml(d, builtInNarrative(d, directions), brand, { directions, madeAt: "2026-12-05T10:00:00Z" });
}
const sectionOf = (html: string) => /<section class="section flow engines">[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
const headings = (html: string) => [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);

describe("the Search engines section", () => {
  it("prints each engine's clicks and impressions, Bing's share, the sentences and the window", () => {
    const html = render(ENGINES);
    const s = sectionOf(html);
    assert.ok(s, "there is a section");
    assert.match(s, /<h2>Search engines<\/h2>/);
    assert.match(s, /<td class="strong">Google<\/td><td class="num">18,420<\/td><td class="num">642,900<\/td>/);
    assert.match(s, /<td class="strong">Bing<\/td><td class="num">1,320<\/td><td class="num">64,782<\/td>/);
    assert.match(s, /6\.7%<\/div><div class="tile-k">Bing&#39;s share of clicks/);
    assert.match(s, /<li>Bing brought 1,320 of 19,740 search clicks \(6\.7%\), the same share as the 28 days before\.<\/li>/);
    assert.match(s, /Google: 28 days to 2 Dec · Bing: 4 weeks to 27 Nov/);
    assert.ok(!/<a\s/i.test(s), "text only");
  });

  it("is numbered in order with the rest, after Performance and before the Roadmap", () => {
    const html = render(ENGINES);
    const list = headings(html);
    const at = list.indexOf("Search engines");
    assert.ok(at > 0 && list.indexOf("Roadmap") === at + 1, list.join(" | "));
    const nums = [...html.matchAll(/<div class="sec-num">(\d+)<\/div>/g)].map((m) => Number(m[1]));
    if (nums.length) assert.deepEqual(nums, nums.map((_, i) => i + 1));
  });

  it("keeps hostile text as text", () => {
    const html = render({ ...ENGINES, sentences: [`</style><script>alert(1)</script>`], window: `<img src=x onerror=alert(2)>` });
    assert.equal((html.match(/<script/gi) ?? []).length, 0);
    assert.ok(!/<img src=x/i.test(html));
    assert.match(sectionOf(html), /&lt;\/style&gt;&lt;script&gt;/);
  });

  it("is left out without Bing, and in the two-page summary", () => {
    const without = render(null);
    assert.equal(sectionOf(without), "");
    assert.ok(!without.includes(REPORT_LABELS.searchEngines));
    assert.equal(sectionOf(render(ENGINES, { depth: "summary" })), "");
    assert.ok(sectionOf(render(ENGINES, { depth: "full" })));
  });

  it("leaves out Bing's share when there is none", () => {
    const s = sectionOf(render({ ...ENGINES, bingShare: null, google: null, sentences: [] }));
    assert.ok(s);
    assert.ok(!s.includes("tile-k"));
    assert.ok(!s.includes("<td class=\"strong\">Google"));
    assert.ok(!s.includes("What stands out"));
  });
});

describe("which property, and when Bing is asked", () => {
  it("the audited site's own property, never another domain's", () => {
    assert.equal(auditedProperty("acme-outdoor.example", ["sc-domain:other.example", "https://www.acme-outdoor.example/"]), "https://www.acme-outdoor.example/");
    assert.equal(auditedProperty("acme-outdoor.example", ["sc-domain:acme-outdoor.example", null]), "sc-domain:acme-outdoor.example");
    assert.equal(auditedProperty("blog.acme-outdoor.example", ["sc-domain:acme-outdoor.example"]), null, "a parent domain's numbers aren't the blog's");
    assert.equal(auditedProperty("", ["sc-domain:acme-outdoor.example"]), null);
  });

  const run = (): AuditRunDetail =>
    ({
      id: "00000000-0000-4000-9000-00000000e001",
      domain: "acme-outdoor.example",
      title: null,
      savedAt: "2026-12-04T10:00:00.000Z",
      scope: "sc-domain:acme-outdoor.example",
      meta: {},
      report: sampleReport(),
      analysis: null,
      config: null,
    }) as unknown as AuditRunDetail;
  const input = (searchEngines: unknown, property: string | null = "sc-domain:acme-outdoor.example") => {
    const r = run();
    return { runId: r.id, run: r, scope: r.scope, property, directions: defaultDirections({ brandSource: "plain" }), searchEngines: searchEngines as never };
  };

  it("adds the section when the source has Bing, asking for the audited site's property", async () => {
    const asked: string[] = [];
    const { digest } = await prepareAuditReport(input(async (p: string) => (asked.push(p), ENGINES)));
    assert.deepEqual(asked, ["sc-domain:acme-outdoor.example"]);
    assert.deepEqual(digest.searchEngines, ENGINES);
  });

  it("skips it quietly: no Bing, a source that fails, no source, or another domain's property", async () => {
    assert.equal((await prepareAuditReport(input(async () => null))).digest.searchEngines, undefined);
    assert.equal(
      (
        await prepareAuditReport(
          input(async () => {
            throw new Error("Bing is down");
          }),
        )
      ).digest.searchEngines,
      undefined,
    );
    assert.equal((await prepareAuditReport(input(null))).digest.searchEngines, undefined);
    const asked: string[] = [];
    const r = input(async (p: string) => (asked.push(p), ENGINES), "sc-domain:client.example");
    r.run.report = { ...r.run.report, siteUrl: null } as never;
    assert.equal((await prepareAuditReport(r)).digest.searchEngines, undefined);
    assert.deepEqual(asked, [], "nothing is asked for a property that isn't the audited site's");
  });

  it("the app's own source asks Bing nothing without a saved key", async () => {
    const calls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL) => {
      calls.push(String(u));
      throw new Error("no network in tests");
    }) as typeof fetch;
    try {
      assert.equal(await searchEnginesFromApp("sc-domain:acme-outdoor.example"), null);
    } finally {
      globalThis.fetch = real;
    }
    assert.deepEqual(calls, []);
  });
});
