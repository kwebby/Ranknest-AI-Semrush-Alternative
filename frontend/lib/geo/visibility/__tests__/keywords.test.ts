// Where the keywords come from and how the set is shaped: every Search Console query paged 25,000 at
// a time until a short page, Labs Ranked Keywords paged 1,000 at a time (with ai_overview_reference),
// exact duplicates merged, branded tagged (never dropped), script languages, filters, top N.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp } from "./setup";

const kw = await import("../keywords");

describe("keyword keys, brands and languages", () => {
  it("merges case, width and spacing duplicates", () => {
    assert.equal(kw.keywordKey("  Best   SEO  Tools "), "best seo tools");
    assert.equal(kw.keywordKey("ＳＥＯ tools"), "seo tools");
  });

  it("tags branded queries however the brand is spelled", () => {
    const terms = kw.brandTermsFor("harbor-lane.example", "harbor lane");
    for (const q of ["harbor lane glasses", "HarborLane reviews", "harbor-lane near me"]) assert.ok(kw.isBranded(q, terms), q);
    assert.ok(!kw.isBranded("cheap glasses", terms));
    // A 2-letter brand would match everything: only the domain written out counts.
    assert.deepEqual(kw.brandTermsFor("hp.com", "hp"), ["hp com"]);
    assert.ok(kw.isBranded("hp.com printer setup", kw.brandTermsFor("hp.com", "hp")));
    assert.ok(!kw.isBranded("hp printer", kw.brandTermsFor("hp.com", "hp")));
  });

  it("detects the script's language, null for Latin", () => {
    assert.equal(kw.detectLang("東京 ラーメン"), "ja");
    assert.equal(kw.detectLang("서울 맛집"), "ko");
    assert.equal(kw.detectLang("北京 烤鸭"), "zh");
    assert.equal(kw.detectLang("лучшие инструменты"), "ru");
    assert.equal(kw.detectLang("best seo tools"), null);
  });
});

describe("Search Console: every query", () => {
  const page = (start: number, n: number) => Array.from({ length: n }, (_, i) => ({ keys: [`query ${start + i}`], clicks: 1, impressions: 100, ctr: 0.01, position: 5 }));

  it("pages with startRow until a short page", async () => {
    const calls: [number, number][] = [];
    const out = await kw.gscKeywords(async (startRow, rowLimit) => {
      calls.push([startRow, rowLimit]);
      return startRow === 0 ? page(0, 25_000) : page(startRow, 1234);
    });
    assert.deepEqual(calls, [[0, 25_000], [25_000, 25_000]]);
    assert.equal(out.rows, 26_234);
    assert.equal(out.pages, 2);
  });

  it("an exactly full last page costs one more (empty) call, and the 50,000 cap holds", async () => {
    const calls: number[] = [];
    await kw.gscKeywords(async (startRow) => {
      calls.push(startRow);
      return startRow < 25_000 ? page(startRow, 25_000) : [];
    });
    assert.deepEqual(calls, [0, 25_000]);
    const capped: number[] = [];
    const out = await kw.gscKeywords(async (startRow, rowLimit) => {
      capped.push(startRow);
      return page(startRow, rowLimit);
    });
    assert.deepEqual(capped, [0, 25_000]);
    assert.equal(out.rows, 50_000);
  });

  it("sums duplicates inside one answer, impression-weighted position; a refresh replaces", () => {
    const terms = kw.brandTermsFor("kelmio.example", "kelmio");
    const set = kw.mergeKeywords(
      new Map(),
      [
        { keyword: "SEO Tools", source: "gsc", impressions: 100, clicks: 10, position: 2 },
        { keyword: "seo  tools", source: "gsc", impressions: 300, clicks: 5, position: 6 },
        { keyword: "kelmio seo", source: "gsc", impressions: 50, clicks: 20, position: 1 },
      ],
      terms,
    );
    assert.equal(set.size, 2);
    const row = set.get("seo tools")!;
    assert.equal(row.impressions, 400);
    assert.equal(row.clicks, 15);
    assert.equal(row.position, 5);
    assert.equal(set.get("kelmio seo")!.branded, true, "branded is tagged, not dropped");
    kw.mergeKeywords(set, [{ keyword: "seo tools", source: "gsc", impressions: 7, clicks: 0, position: 9 }], terms);
    assert.equal(set.get("seo tools")!.impressions, 7, "a fresh Search Console window replaces the old numbers");
    kw.mergeKeywords(set, [{ keyword: "SEO tools", source: "paste" }], terms);
    assert.deepEqual(set.get("seo tools")!.sources, ["gsc", "paste"]);
  });
});

describe("DataForSEO Labs ranked keywords", () => {
  it("reads the sample: keyword, volume, rank, url and ai_overview_reference", async () => {
    const sample = madeUp<{ tasks: { cost: number; result: { total_count: number; items: unknown[] }[] }[] }>("labs-ranked-keywords-live");
    const res = sample.tasks[0].result[0];
    const payloads: Record<string, unknown>[] = [];
    const out = await kw.labsKeywords(
      async (payload) => {
        payloads.push(payload);
        return { totalCount: res.total_count, items: res.items as never, cost: sample.tasks[0].cost };
      },
      "dataforseo.com",
      { locationName: "United States", languageCode: "en", wanted: 10 },
    );
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0].item_types, ["organic", "ai_overview_reference"]);
    assert.equal(payloads[0].limit, 10);
    assert.equal(out.inputs.length, res.items.length);
    const first = out.inputs[0];
    assert.equal(first.keyword, "car range");
    assert.equal(first.volume, 140);
    assert.equal(first.rank, 1);
    assert.equal(first.url, "https://dataforseo.com/free-seo-stats/top-1000-keywords");
    const aio = out.inputs.find((i) => i.keyword === "car range and charging time")!;
    assert.equal(aio.aioCited, true);
    assert.equal(out.cost, 0.011);
  });

  it("pages 1,000 at a time to the count asked for, and stops at the target's total", async () => {
    const offsets: [number, number][] = [];
    const items = (offset: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ keyword_data: { keyword: `k ${offset + i}`, keyword_info: { search_volume: 9000 - offset - i } }, ranked_serp_element: { serp_item: { type: "organic", rank_group: 3, url: "https://x.com/" } } }));
    const out = await kw.labsKeywords(
      async (p) => {
        offsets.push([Number(p.offset), Number(p.limit)]);
        const total = 2_400;
        const n = Math.max(0, Math.min(Number(p.limit), total - Number(p.offset)));
        return { totalCount: total, items: items(Number(p.offset), n), cost: 0.012 + n * 0.00012 };
      },
      "x.com",
      { locationName: "United States", languageCode: "en", wanted: 5_000 },
    );
    assert.deepEqual(offsets, [[0, 1000], [1000, 1000], [2000, 1000]]);
    assert.equal(out.items, 2_400);
    assert.equal(out.calls, 3);
  });
});

describe("filters and the top N", () => {
  const terms = kw.brandTermsFor("kelmio.example", "kelmio");
  const set = [
    ...kw.mergeKeywords(
      new Map(),
      [
        { keyword: "kelmio login", source: "gsc", impressions: 900, clicks: 400, position: 1 },
        { keyword: "seo audit", source: "gsc", impressions: 500, clicks: 5, position: 8 },
        { keyword: "東京 ラーメン", source: "gsc", impressions: 40, clicks: 0, position: 30 },
        { keyword: "pasted idea", source: "paste" },
      ],
      terms,
    ).values(),
  ];

  it("defaults to every keyword; branded, impressions, language and source narrow it", () => {
    assert.equal(kw.applyFilter(set).length, 4);
    assert.deepEqual(kw.applyFilter(set, { branded: "exclude" }).map((k) => k.keyword), ["seo audit", "東京 ラーメン", "pasted idea"]);
    assert.deepEqual(kw.applyFilter(set, { branded: "only" }).map((k) => k.keyword), ["kelmio login"]);
    assert.equal(kw.applyFilter(set, { minImpressions: 100 }).length, 2);
    assert.deepEqual(kw.applyFilter(set, { langs: ["ja"] }).map((k) => k.keyword), ["東京 ラーメン"]);
    assert.deepEqual(kw.applyFilter(set, { sources: ["paste"] }).map((k) => k.keyword), ["pasted idea"]);
    const f = kw.facetCounts(set);
    assert.equal(f.branded, 1);
    assert.deepEqual(f.langs, [{ lang: "latin", count: 3 }, { lang: "ja", count: 1 }]);
  });

  it("top N by impressions, keywords without numbers last; 'all' keeps every one", () => {
    assert.deepEqual(kw.selectKeywords(set, {}, { mode: "top", top: 2 }).map((k) => k.keyword), ["kelmio login", "seo audit"]);
    assert.equal(kw.selectKeywords(set, {}, { mode: "all", top: 2 }).length, 4);
    assert.equal(kw.selectKeywords(set, {}, { mode: "all", top: 2 }).at(-1)!.keyword, "pasted idea");
  });

  it("a pasted list drops bullets, blanks and repeats; the old report's questions are free keywords", () => {
    assert.deepEqual(kw.parsePasted("- best seo\n2) AI seo\n\nbest  SEO\n• schema markup").map((k) => k.keyword), ["best seo", "AI seo", "schema markup"]);
    const found = kw.discoveredQuestions({ google: { prompts: [{ question: "what is kelmio" }], mentionKeywords: [{ keyword: "seo blog" }] }, chatgpt: { prompts: [{ question: "best seo blogs" }] } });
    assert.deepEqual(found.map((k) => k.keyword), ["what is kelmio", "seo blog", "best seo blogs"]);
  });
});
