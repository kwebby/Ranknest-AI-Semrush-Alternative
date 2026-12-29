// lib/llm-prompt/audit.ts: one prompt per issue type, the developer brief and the alt-text prompt.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { demoAuditReport } from "@/lib/audit/demo";
import type { AuditPage, AuditReport } from "@/lib/audit/types";
import { affectedPages, buildAltTextPrompt, buildAuditBriefPrompt, buildAuditIssuePrompt, issueFamily } from "../audit";
import { HOSTILE, assertNeutralised, assertSkeleton, dataBlock } from "./helpers";

const fresh = (): AuditReport => structuredClone(demoAuditReport("example.com"));

/** A report where one rule fails on `n` extra pages — far past the 60-URL display sample. */
function bigReport(n: number, id = "title-short"): AuditReport {
  const r = fresh();
  const base = r.pages.find((p) => p.statusCode === 200)!;
  const extra: AuditPage[] = Array.from({ length: n }, (_, i) => ({
    ...base,
    url: `https://example.com/bulk/${String(i).padStart(4, "0")}`,
    title: `Bulk ${i}`,
    inbound: i % 7,
    indexable: i % 5 !== 0,
    issueIds: [id],
  }));
  r.pages = [...r.pages.filter((p) => !(p.issueIds ?? []).includes(id)), ...extra];
  const hint = r.hints.find((h) => h.id === id)!;
  hint.count = n;
  hint.sample = extra.slice(0, 60).map((p) => p.url);
  return r;
}

describe("one issue type", () => {
  it("lists every affected URL from issueIds, not the 60-URL sample", () => {
    const r = bigReport(150);
    const doc = buildAuditIssuePrompt(r, "title-short")!;
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 150);
    const data = dataBlock(doc.markdown);
    for (let i = 0; i < 150; i++) assert.ok(data.includes(`/bulk/${String(i).padStart(4, "0")}>`), `row ${i}`);
    assert.match(doc.markdown, /All 150 affected URLs, indexable and most-linked first\./);
    assert.match(doc.markdown, /The data is complete: 150 affected URLs, not a sample\./);
    assert.equal(doc.sourceId, "audit:issue:title-short");
  });

  it("orders indexable pages first, then the most linked-to", () => {
    const r = bigReport(20);
    const data = dataBlock(buildAuditIssuePrompt(r, "title-short")!.markdown);
    const rows = data.split("\n").filter((l) => /^\| \d+ \| </.test(l));
    const urls = rows.map((l) => /<([^>]+)>/.exec(l)![1]);
    const pages = urls.map((u) => r.pages.find((p) => p.url === u)!);
    const firstNonIndexable = pages.findIndex((p) => !p.indexable);
    assert.ok(firstNonIndexable > 0 && pages.slice(firstNonIndexable).every((p) => !p.indexable), "indexable first");
    for (let i = 1; i < firstNonIndexable; i++) assert.ok(pages[i - 1].inbound >= pages[i].inbound, "then inbound links, high to low");
  });

  it("falls back to the saved sample, and says so, for an audit saved before issueIds", () => {
    const r = bigReport(150);
    for (const p of r.pages) delete (p as Partial<AuditPage>).issueIds;
    const hint = r.hints.find((h) => h.id === "title-short")!;
    assert.deepEqual(affectedPages(r, hint).partial, true);
    const doc = buildAuditIssuePrompt(r, "title-short")!;
    assert.equal(doc.count, 60);
    assert.match(doc.markdown, /60 of the 150 affected URLs\. This audit was saved before/);
  });

  it("shapes the prompt by the issue's family", () => {
    const r = fresh();
    for (const h of r.hints.filter((x) => !x.siteLevel)) assert.notEqual(issueFamily(h.id), "generic", h.id);
    const titles = buildAuditIssuePrompt(r, "title-duplicate")!.markdown;
    assert.match(titles, /^# Rewrite 4 page titles on example\.com/);
    assert.match(titles, /\| URL \| New title \| Characters \|/);
    assert.match(titles, /#### Duplicate groups \(2\)/);
    const dead = buildAuditIssuePrompt(r, "4xx")!.markdown;
    assert.match(dead, /^# Fix 1 dead URL on example\.com/);
    assert.match(dead, /Decision \(restore \/ 301 \/ 410\)/);
    assert.match(dead, /#### Dead URLs found in the crawl/);
    const broken = buildAuditIssuePrompt(r, "broken-internal-link")!.markdown;
    assert.match(broken, /#### The work list: dead URLs found in the crawl/);
    const redirect = buildAuditIssuePrompt(r, "redirect-chain")!.markdown;
    assert.match(redirect, /curl -sIL/);
    assert.notEqual(titles.slice(titles.indexOf("## 2.")), redirect.slice(redirect.indexOf("## 2.")), "not one template with a word swapped");
  });

  it("writes site-wide findings as one fix with the facts it needs", () => {
    const doc = buildAuditIssuePrompt(fresh(), "geo-block-gptbot")!;
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 1);
    assert.match(doc.markdown, /robots\.txt lines/);
    assert.match(dataBlock(doc.markdown), /\| GPTBot \| OpenAI \| model training \| no \| no \|/);
    assert.match(buildAuditIssuePrompt(fresh(), "geo-no-llms")!.markdown, /- \/llms\.txt found: no/);
  });

  it("hands the alt-text rule to the alt-text prompt, and answers null for an unknown rule", () => {
    assert.equal(buildAuditIssuePrompt(fresh(), "nope"), null);
    const r = fresh();
    if (r.hints.some((h) => h.id === "img-alt-missing")) assert.equal(buildAuditIssuePrompt(r, "img-alt-missing")!.sourceId, "audit:images:alt");
  });

  it("neutralises instructions hidden in page titles and descriptions", () => {
    const r = fresh();
    for (const p of r.pages.filter((x) => (x.issueIds ?? []).includes("title-duplicate"))) {
      p.title = HOSTILE;
      p.metaDescription = HOSTILE;
    }
    assertNeutralised(buildAuditIssuePrompt(r, "title-duplicate")!.markdown);
  });

  it("is deterministic", () => {
    assert.equal(buildAuditIssuePrompt(fresh(), "desc-duplicate")!.markdown, buildAuditIssuePrompt(fresh(), "desc-duplicate")!.markdown);
  });
});

describe("developer brief", () => {
  it("lists every page with an issue, most errors first, and every issue code once in the reference", () => {
    const r = fresh();
    const doc = buildAuditBriefPrompt(r);
    assertSkeleton(doc.markdown);
    const withIssues = r.pages.filter((p) => (p.issueIds ?? []).length);
    const site = r.hints.filter((h) => h.siteLevel).length;
    assert.equal(doc.count, withIssues.length + site);
    const data = dataBlock(doc.markdown);
    for (const p of withIssues) assert.ok(data.includes(`<${p.url}>`), p.url);
    const lines = data.split("\n");
    for (const h of r.hints) assert.equal(lines.filter((l) => l.startsWith(`| \`${h.id}\` |`)).length, 1, h.id);
    const rows = data.split("\n").filter((l) => /^\| \d+ \| </.test(l));
    const errors = rows.map((l) => Number(l.split(" | ")[4]));
    assert.deepEqual(errors, [...errors].sort((a, b) => b - a));
  });

  it("covers a big site in full", () => {
    const doc = buildAuditBriefPrompt(bigReport(400));
    assert.ok(dataBlock(doc.markdown).includes("/bulk/0399>"));
  });

  it("follows the Issues tab filter", () => {
    const r = fresh();
    const doc = buildAuditBriefPrompt(r, { hintIds: ["4xx", "title-duplicate"], filterLabel: "errors only · SEO" });
    const data = dataBlock(doc.markdown);
    assert.match(doc.markdown, /“errors only · SEO”/);
    assert.match(doc.markdown, /^# Developer brief: fix 2 issue types/);
    assert.ok(!data.includes("`desc-duplicate`"));
    assert.equal(doc.sourceId, "audit:brief:filtered");
    assert.equal(doc.fileName, "site-audit-developer-brief-errors-only-seo-llm-prompt-example-com.md");
  });

  it("has an empty state", () => {
    const r = fresh();
    r.hints = [];
    const doc = buildAuditBriefPrompt(r);
    assert.equal(doc.count, 0);
    assert.match(dataBlock(doc.markdown), /No issues in scope/);
  });
});

describe("alt text", () => {
  it("lists every stored image missing alt, most-used first, and every page that has one", () => {
    const r = fresh();
    r.images = {
      total: 5,
      missingAlt: 3,
      emptyAlt: 1,
      rows: [
        { src: "https://example.com/a/team-photo_2024.jpg", alt: null, missingAlt: true, uses: 2, firstSeenOn: "https://example.com/about" },
        { src: "https://example.com/logo.svg", alt: "", missingAlt: true, uses: 9, firstSeenOn: "https://example.com/" },
        { src: `data:image/png;base64,${"Q".repeat(4000)}`, alt: null, missingAlt: true, uses: 1, firstSeenOn: "https://example.com/x" },
        { src: "https://example.com/ok.png", alt: "A chart", missingAlt: false, uses: 50, firstSeenOn: "https://example.com/" },
      ],
    };
    r.pages[0].issueIds = [...(r.pages[0].issueIds ?? []), "img-alt-missing"];
    const doc = buildAltTextPrompt(r);
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 3);
    const data = dataBlock(doc.markdown);
    assert.ok(data.indexOf("logo.svg") < data.indexOf("team-photo"), "most-used first");
    assert.ok(!data.includes("ok.png"), "images with alt text are left out");
    assert.match(data, /empty \(alt=""\)/);
    assert.match(data, /team photo 2024/, "file-name hint");
    assert.match(data, /data:image\/png \(inline data, 4,022 characters\)/);
    assert.ok(!data.includes("QQQQQQQQ"));
    assert.match(data, /#### Pages with at least one image missing alt text \(1\)/);
  });

  it("says how many images the saved audit could not list", () => {
    const r = fresh();
    r.images = { total: 3000, missingAlt: 2100, emptyAlt: 0, rows: [{ src: "https://example.com/i.png", alt: null, missingAlt: true, uses: 1, firstSeenOn: "https://example.com/" }] };
    assert.match(buildAltTextPrompt(r).markdown, /\*\*Not listed:\*\* 2,099 more images without alt text/);
  });

  it("has an empty state", () => {
    const r = fresh();
    r.images = { total: 2, missingAlt: 0, emptyAlt: 0, rows: [] };
    for (const p of r.pages) p.issueIds = (p.issueIds ?? []).filter((id) => id !== "img-alt-missing");
    const doc = buildAltTextPrompt(r);
    assert.equal(doc.count, 0);
    assert.match(dataBlock(doc.markdown), /Every image the audit saw has alt text/);
  });
});
