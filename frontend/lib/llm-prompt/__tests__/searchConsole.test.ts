// lib/llm-prompt/searchConsole.ts: the Indexation and Cannibalization prompts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CannibalGroup, IndexStatus, IndexationPage, IndexationReport } from "@/lib/gsc/types";
import { buildCannibalizationPrompt, buildIndexationPrompt } from "../searchConsole";
import { HOSTILE, assertNeutralised, assertSkeleton, dataBlock } from "./helpers";

const S = "https://site.example";
const ip = (path: string, status: IndexStatus, extra: Partial<IndexationPage> = {}): IndexationPage => ({
  url: `${S}${path}`,
  inSitemap: true,
  impressions: 0,
  clicks: 0,
  status,
  ...extra,
});

const report = (pages: IndexationPage[]): IndexationReport => ({
  siteUrl: "sc-domain:site.example",
  displayName: "site.example",
  generatedAt: "2026-10-01T12:00:00Z",
  sitemaps: [],
  totals: { universe: pages.length, submitted: pages.length, indexed: pages.filter((p) => p.status === "indexed").length, notIndexed: 0, excluded: 0, errors: 0, unknown: 0, inspected: 0, coveragePct: 0 },
  quota: { usedToday: 0, limit: 2000 },
  pages,
});

describe("indexation prompt", () => {
  const pages = [
    ip("/ok", "indexed", { impressions: 900 }),
    ip("/later", "unknown"),
    ip("/gone", "error", { coverageState: "Not found (404)", crawl: { statusCode: 404, title: "", wordCount: 0, hasNoindex: false, canonical: "" } }),
    ip("/thin-a", "crawled-not-indexed", { impressions: 3, coverageState: "Crawled - currently not indexed", lastCrawlTime: "2026-09-20T08:00:00Z" }),
    ip("/thin-b", "crawled-not-indexed", { impressions: 40, coverageState: "Crawled - currently not indexed", googleCanonical: `${S}/main`, userCanonical: `${S}/thin-b` }),
    ip("/new", "discovered-not-indexed", { inSitemap: false }),
    ip("/hidden", "excluded", { coverageState: "Excluded by 'noindex' tag", crawl: { statusCode: 200, title: "Hidden", wordCount: 500, hasNoindex: true, canonical: "" } }),
  ];

  it("lists every not-indexed page by verdict, most impressions first, and leaves indexed/uninspected out", () => {
    const doc = buildIndexationPrompt(report(pages));
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 5);
    const data = dataBlock(doc.markdown);
    assert.ok(!data.includes("/ok>") && !data.includes("/later>"));
    const order = ["/thin-b>", "/thin-a>", "/new>", "/hidden>", "/gone>"].map((u) => data.indexOf(u));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "crawled → discovered → excluded → error; impressions high to low");
    assert.match(data, /### Crawled – currently not indexed \(2\)/);
    assert.match(data, /Google chose <https:\/\/site\.example\/main>, you declared <https:\/\/site\.example\/thin-b>/);
    assert.match(data, /HTTP 200, noindex, 500 words/);
    assert.match(data, /\| 5 \| <https:\/\/site\.example\/gone>/, "numbering runs across groups");
    assert.match(doc.markdown, /1 not inspected yet \(left out/);
    assert.match(doc.markdown, /^# Get 5 pages indexed on site\.example/);
  });

  it("adds the earlier AI note only when there is one", () => {
    assert.ok(!buildIndexationPrompt(report(pages)).markdown.includes("Earlier AI note"));
    const withAi = pages.map((p) => (p.url.endsWith("/new") ? { ...p, ai: { whyNotIndexed: HOSTILE, recommendations: [], priority: "high" as const, generatedAt: "x", model: "heuristic" } } : p));
    const md = buildIndexationPrompt(report(withAi)).markdown;
    assert.match(md, /Earlier AI note/);
    assertNeutralised(md);
  });

  it("flags the demo view", () => {
    assert.match(buildIndexationPrompt(report(pages), { demo: true }).markdown, /\*\*Sample data\.\*\*/);
  });

  it("has an empty state that points at Inspect pages", () => {
    const doc = buildIndexationPrompt(report([ip("/ok", "indexed"), ip("/later", "unknown")]));
    assert.equal(doc.count, 0);
    assert.match(dataBlock(doc.markdown), /1 page hasn't been inspected yet — press "Inspect pages"/);
  });

  it("lists a big report in full", () => {
    const many = Array.from({ length: 700 }, (_, i) => ip(`/p/${i}`, "discovered-not-indexed", { impressions: i }));
    const doc = buildIndexationPrompt(report(many));
    assert.equal(doc.count, 700);
    const data = dataBlock(doc.markdown);
    assert.ok(data.indexOf("/p/699>") < data.indexOf("/p/0>"));
    assert.match(data, /\| 700 \| <https:\/\/site\.example\/p\/0>/);
  });
});

describe("cannibalization prompt", () => {
  const groups: CannibalGroup[] = [
    { keyword: "small kw", totalClicks: 5, pages: [{ url: `${S}/x`, position: 4, clicks: 3, impressions: 90 }, { url: `${S}/y`, position: 9, clicks: 2, impressions: 60 }] },
    {
      keyword: "big kw",
      totalClicks: 100,
      pages: [
        { url: `${S}/b`, position: 3.2, clicks: 20, impressions: 900 },
        { url: `${S}/a`, position: 5.55, clicks: 80, impressions: 1200 },
        { url: `${S}/c`, position: 12, clicks: 0, impressions: 300 },
      ],
    },
  ];
  const base = { siteUrl: "sc-domain:site.example", displayName: "site.example", generatedAt: "2026-10-02T00:00:00Z" };

  it("lists every keyword, most clicks first, pages by clicks with their click share", () => {
    const doc = buildCannibalizationPrompt({ ...base, groups });
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 2);
    const data = dataBlock(doc.markdown);
    assert.ok(data.indexOf("“big kw”") < data.indexOf("“small kw”"));
    const big = data.slice(data.indexOf("“big kw”"), data.indexOf("“small kw”"));
    assert.ok(big.indexOf("/a>") < big.indexOf("/b>") && big.indexOf("/b>") < big.indexOf("/c>"));
    assert.match(big, /\| <https:\/\/site\.example\/a> \| 5\.6 \| 80 \| 1,200 \| 80% \|/);
    assert.match(big, /3 pages · 100 clicks · 2,400 impressions/);
    assert.match(doc.markdown, /^# Resolve keyword cannibalization for 2 keywords on site\.example/);
  });

  it("says when branded keywords were hidden", () => {
    assert.match(buildCannibalizationPrompt({ ...base, groups, brandedHidden: 3 }).markdown, /\*\*Left out:\*\* 3 branded keywords/);
  });

  it("neutralises instructions hidden in a search query", () => {
    assertNeutralised(buildCannibalizationPrompt({ ...base, groups: [{ ...groups[0], keyword: HOSTILE }] }).markdown);
  });

  it("has an empty state", () => {
    const doc = buildCannibalizationPrompt({ ...base, groups: [] });
    assert.equal(doc.count, 0);
    assert.match(dataBlock(doc.markdown), /No keyword has more than one page/);
  });
});
