// lib/llm-prompt/internalLinks.ts: the orphan-pages and link-opportunities prompts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildIlMap, type IlEdgeSeed, type IlPageSeed } from "@/lib/internal-links/build";
import { demoMap } from "@/lib/internal-links/demo";
import type { IlSuggestion } from "@/lib/internal-links/types";
import { buildLinkOpportunitiesPrompt, buildOrphanLinksPrompt, ilSourceLabel, orphanLinkPlan } from "../internalLinks";
import { HOSTILE, assertNeutralised, assertSkeleton, dataBlock } from "./helpers";

const O = "https://shop.example";
const page = (path: string, title: string, extra: Partial<IlPageSeed> = {}): IlPageSeed => ({ url: `${O}${path}`, title, indexed: true, ...extra });
const content = (from: string, to: string, anchor = "link"): IlEdgeSeed => ({ source: `${O}${from}`, target: `${O}${to}`, anchor, placement: "content" });
const nav = (from: string, to: string): IlEdgeSeed => ({ source: `${O}${from}`, target: `${O}${to}`, anchor: "nav", placement: "boilerplate" });

describe("orphan prompt on the demo map", () => {
  const map = demoMap();
  const doc = buildOrphanLinksPrompt(map);

  it("lists every orphan, most words first, with the skeleton intact", () => {
    assertSkeleton(doc.markdown);
    const orphans = map.pages.filter((p) => p.isOrphan);
    assert.equal(doc.count, orphans.length);
    assert.equal(doc.count, map.stats.orphans);
    const data = dataBlock(doc.markdown);
    for (const p of orphans) assert.ok(data.includes(`<${p.url}>`), p.url);
    // /blog/cold-email (2,000 words) before /blog/gdpr (1,400)
    assert.ok(data.indexOf("/blog/cold-email>") < data.indexOf("/blog/gdpr>"));
    assert.match(doc.markdown, /^# Fix 2 orphan pages on mailflow\.example with inline internal links\n/);
    assert.match(doc.markdown, /\*\*Sample data\.\*\*/);
    assert.equal(doc.sourceId, "internal-links:orphans");
    assert.equal(doc.fileName, "orphan-pages-llm-prompt-mailflow-example.md");
  });

  it("ranks the page whose body already mentions the topic first, with its sentence", () => {
    const [cold] = orphanLinkPlan(map);
    assert.equal(cold.page.url, `https://mailflow.example/blog/cold-email`);
    assert.equal(cold.candidates[0].url, "https://mailflow.example/guides/email-marketing");
    assert.equal(cold.candidates[0].anchor, "cold email outreach");
    assert.match(cold.candidates[0].context ?? "", /cold email outreach/);
    assert.ok(cold.candidates.length <= 5);
    assert.ok(cold.anchors.includes("cold email"), "the top search query is an anchor idea");
  });

  it("never offers the orphan itself or a page Google doesn't index", () => {
    for (const row of orphanLinkPlan(map)) {
      for (const c of row.candidates) {
        assert.notEqual(c.url, row.page.url);
        assert.notEqual(c.url, "https://mailflow.example/contact", "the /contact page is not indexed");
      }
    }
  });

  it("is deterministic", () => {
    assert.equal(buildOrphanLinksPrompt(demoMap()).markdown, doc.markdown);
  });

  it("reads the URL source from the map's note", () => {
    assert.equal(ilSourceLabel({ note: "Source: sitemap · 40 pages crawled" }), "sitemap");
    assert.equal(ilSourceLabel({ note: "Source: Search Console (indexed) · 9 pages crawled" }), "Search Console (indexed)");
    assert.equal(ilSourceLabel({ demo: true }), "built-in sample site");
    assert.equal(ilSourceLabel({}), "crawl");
  });
});

describe("orphan prompt: complete data, structure signals, escaping, empty", () => {
  it("lists all 130 orphans of a big site, not a display sample", () => {
    const pages = [page("/", "Home"), ...Array.from({ length: 130 }, (_, i) => page(`/p/${i}`, `Page ${i}`, { words: 1000 - i }))];
    const map = buildIlMap({ property: "sc-domain:shop.example", pages, edges: [], now: "2026-02-03T04:05:06Z" });
    const doc = buildOrphanLinksPrompt(map);
    assert.equal(doc.count, 130);
    assert.match(doc.markdown, /### Orphan 130 of 130/);
    assert.match(doc.markdown, /The data is complete: 130 orphan pages, not a sample\./);
    assert.match(doc.markdown, /\*\*Data collected:\*\* 2026-02-03 04:05 UTC/);
    // most words first: /p/0 (1000 words) is Orphan 1
    assert.match(doc.markdown, /### Orphan 1 of 130\n\n- \*\*URL:\*\* <https:\/\/shop\.example\/p\/0>/);
  });

  it("offers the parent hub and same-section pages, and says how the page is reached now", () => {
    const pages = [
      page("/", "Home"),
      page("/integrations", "Integrations"),
      page("/integrations/stripe", "Stripe payments integration", { words: 800, topQuery: "stripe integration", coverageState: "Submitted and indexed" }),
      page("/integrations/paypal", "PayPal payments integration", { words: 600 }),
      page("/blog/unrelated", "Gardening tips for spring", { words: 900 }),
      page("/hidden", "Not indexed page", { indexed: false }),
    ];
    const edges = [nav("/", "/integrations"), nav("/integrations", "/integrations/stripe"), content("/", "/integrations/paypal"), content("/integrations", "/integrations/paypal"), content("/blog/unrelated", "/integrations")];
    const map = buildIlMap({ property: "sc-domain:shop.example", pages, edges, now: "2026-01-01T00:00:00Z" });
    const row = orphanLinkPlan(map).find((r) => r.page.url.endsWith("/stripe"));
    assert.ok(row, "stripe is an orphan (only a nav link reaches it)");
    assert.equal(row.depth, 2);
    assert.equal(row.chromeInlinks, 1);
    const urls = row.candidates.map((c) => c.url);
    assert.ok(urls.includes(`${O}/integrations`), "parent hub");
    assert.ok(urls.includes(`${O}/integrations/paypal`), "same section and topic");
    assert.ok(!urls.includes(`${O}/hidden`), "not indexed");
    assert.ok(!urls.includes(`${O}/blog/unrelated`), "nothing ties it in");
    const hub = row.candidates.find((c) => c.url === `${O}/integrations`);
    assert.ok(hub?.reasons.includes("parent section hub"));
    assert.ok(row.anchors.includes("stripe integration"));

    const md = buildOrphanLinksPrompt(map).markdown;
    assert.match(md, /2 clicks from the homepage/);
    assert.match(md, /Google says “Submitted and indexed”/);
  });

  it("flags body links that carry rel=nofollow", () => {
    const pages = [page("/", "Home"), page("/a", "Alpha topic page"), page("/b", "Beta topic page")];
    const edges: IlEdgeSeed[] = [{ ...content("/a", "/b"), nofollow: true }, content("/", "/a")];
    const map = buildIlMap({ property: O, pages, edges });
    const row = orphanLinkPlan(map).find((r) => r.page.url.endsWith("/b"));
    assert.deepEqual(row?.nofollowFrom, [`${O}/a`]);
    assert.match(buildOrphanLinksPrompt(map).markdown, /rel="nofollow" \(pass nothing\):\*\* <https:\/\/shop\.example\/a>/);
  });

  it("neutralises instructions hidden in titles, queries and sentences", () => {
    const pages = [page("/", "Home"), page("/guide", HOSTILE, { topQuery: HOSTILE, words: 500 }), page("/source", `Source ${HOSTILE}`)];
    const suggestions: IlSuggestion[] = [
      { sourceUrl: `${O}/source`, targetUrl: `${O}/guide`, direction: "inlink", anchor: HOSTILE, score: 0.8, context: HOSTILE },
    ];
    const map = buildIlMap({ property: O, pages, edges: [content("/", "/source")], suggestions });
    assertNeutralised(buildOrphanLinksPrompt(map).markdown);
    assertNeutralised(buildLinkOpportunitiesPrompt(map).markdown);
  });

  it("says there is nothing to fix when no page is an orphan", () => {
    const map = buildIlMap({ property: O, pages: [page("/", "Home"), page("/a", "A")], edges: [content("/", "/a")] });
    const doc = buildOrphanLinksPrompt(map);
    assert.equal(doc.count, 0);
    assertSkeleton(doc.markdown);
    assert.match(dataBlock(doc.markdown), /No orphan pages/);
    assert.ok(!doc.markdown.includes("### Orphan 1"));
    assert.match(doc.markdown, /^# Fix 0 orphan pages on shop\.example/);
  });
});

describe("link opportunities prompt", () => {
  const pages = [page("/", "Home"), page("/a", "Hub A"), page("/b", "Hub B"), page("/t1", "Target one"), page("/t2", "Target two"), page("/t3", "Target three")];
  const edges = [content("/", "/a"), content("/", "/b"), content("/a", "/t2"), content("/b", "/t2"), content("/", "/t2"), content("/", "/t3")];
  const s = (src: string, tgt: string, anchor: string, score: number, direction: IlSuggestion["direction"] = "inlink"): IlSuggestion => ({
    sourceUrl: `${O}${src}`,
    targetUrl: `${O}${tgt}`,
    direction,
    anchor,
    score,
    context: `…a sentence about ${anchor}…`,
  });
  const suggestions = [
    s("/a", "/t2", "target two", 0.9),
    s("/a", "/t1", "target one", 0.7),
    s("/a", "/t1", "hub note", 0.95, "outlink"),
    s("/b", "/t3", "target three", 0.6),
  ];
  const map = buildIlMap({ property: O, pages, edges, suggestions });

  it("groups by the page to edit, one row per target, least-linked targets first", () => {
    const doc = buildLinkOpportunitiesPrompt(map);
    assertSkeleton(doc.markdown);
    assert.equal(doc.count, 3, "the hub note for /a → /t1 merges into the body-text match");
    const data = dataBlock(doc.markdown);
    assert.ok(data.indexOf("**Edit this page:** <https://shop.example/a>") < data.indexOf("**Edit this page:** <https://shop.example/b>"));
    // on /a: /t1 (orphan, 0 in) before /t2 (3 in), even though /t2 matched better
    const onA = data.slice(data.indexOf("shop.example/a>"), data.indexOf("shop.example/b>"));
    assert.ok(onA.indexOf("/t1>") < onA.indexOf("/t2>"));
    assert.match(onA, /“target one”/);
    assert.ok(!onA.includes("hub note"));
    assert.match(data, /\| 3 \| <https:\/\/shop\.example\/t3>/, "items are numbered across pages");
    assert.match(doc.markdown, /^# Add 3 contextual internal links on shop\.example/);
    assert.match(doc.markdown, /The Opportunities tab lists 4: 1 folded into another row for the same pair of pages\./);
  });

  it("has an empty state", () => {
    const empty = buildLinkOpportunitiesPrompt(buildIlMap({ property: O, pages, edges }));
    assert.equal(empty.count, 0);
    assert.match(dataBlock(empty.markdown), /No link to add/);
  });
});
