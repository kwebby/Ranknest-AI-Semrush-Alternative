// The pure half: brand state from CheckFacts, one row per query across keywords and engines, the
// "Your brand" text and sort, the table filters, and Knowledge Base coverage by words.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./setup";

const m = await import("../model");

const hit = (o: Partial<import("../model").FanoutHit> & { query: string; keyword: string }): import("../model").FanoutHit => ({
  qkey: o.query.toLowerCase(),
  engine: "chatgpt",
  kwKey: o.keyword.toLowerCase(),
  brand: "absent",
  kind: null,
  times: 1,
  firstSeen: "2026-10-01T00:00:00.000Z",
  lastSeen: "2026-10-01T00:00:00.000Z",
  ...o,
});

describe("brand state", () => {
  it("cited wins over named; no answer is none", () => {
    assert.equal(m.brandOfFacts({ a: true, c: true, m: true }), "cited");
    assert.equal(m.brandOfFacts({ a: true, c: false, m: true }), "named");
    assert.equal(m.brandOfFacts({ a: true, c: false, m: false }), "absent");
    assert.equal(m.brandOfFacts({ a: false, c: false, m: false }), "none");
  });
});

describe("aggregate", () => {
  const hits = [
    hit({ query: "SEO basics", keyword: "kw 0", brand: "cited", times: 2, lastSeen: "2026-10-05T00:00:00.000Z" }),
    hit({ query: "SEO basics", keyword: "kw 1", brand: "named" }),
    hit({ query: "SEO basics", keyword: "kw 2", brand: "absent", engine: "claude" }),
    hit({ query: "SEO basics", keyword: "kw 0", engine: "google_predicted", brand: "none", kind: "related" }),
    hit({ query: "best rank tracker", keyword: "kw 3", engine: "google_predicted", brand: "none", kind: "comparative" }),
  ];
  const rows = m.aggregate(hits, new Set(["seo basics"]), new Map([["seo basics", { key: "seo basics", query: "SEO basics", level: "weak" as const, url: "https://kelmio.example/a", heading: "A", score: 0.5, matched: 1, terms: 2, passage: "…" }]]));

  it("one row per query: keywords, engines (display order), times and brand counts", () => {
    assert.equal(rows.length, 2);
    const seo = rows[0];
    assert.equal(seo.query, "SEO basics");
    assert.equal(seo.keywordCount, 3);
    assert.deepEqual(seo.engines, ["chatgpt", "claude", "google_predicted"]);
    assert.equal(seo.times, 5);
    assert.deepEqual(seo.brand, { cited: 1, named: 1, absent: 1, answers: 3 });
    assert.equal(seo.predictedOnly, false);
    assert.equal(seo.tracked, true);
    assert.equal(seo.coverage?.level, "weak");
    assert.deepEqual(seo.kinds, ["related"]);
    // Newest first in the row detail.
    assert.equal(seo.from[0].keyword, "kw 0");
    assert.equal(seo.lastSeen, "2026-10-05T00:00:00.000Z");
  });

  it("a query only Google's predicted list has is predicted-only, with no answer to judge", () => {
    const r = rows[1];
    assert.equal(r.predictedOnly, true);
    assert.equal(m.bestBrand(r), "none");
    assert.equal(m.brandText(r), "No answer to check");
    assert.equal(m.brandSortValue(r), -1);
  });

  it("brand text says how many answers, never colour alone", () => {
    assert.equal(m.brandText(rows[0]), "Cited in 1 of 3 answers · named in 1");
    assert.equal(m.brandText({ brand: { cited: 0, named: 2, absent: 0, answers: 2 } }), "Named in 2 of 2 answers");
    assert.equal(m.brandText({ brand: { cited: 0, named: 0, absent: 1, answers: 1 } }), "Not mentioned in the answer");
    assert.equal(m.brandText({ brand: { cited: 0, named: 0, absent: 3, answers: 3 } }), "Not mentioned in any of 3 answers");
    assert.ok(m.brandSortValue({ brand: { cited: 2, named: 0, absent: 1, answers: 3 } }) > m.brandSortValue({ brand: { cited: 1, named: 2, absent: 0, answers: 3 } }));
  });

  it("filters: engine, real only, brand, not tracked, coverage, search over query and keyword", () => {
    assert.equal(m.filterRows(rows, { engine: "claude" }).length, 1);
    assert.equal(m.filterRows(rows, { engine: "real" }).length, 1);
    assert.equal(m.filterRows(rows, { engine: "google_predicted" }).length, 2);
    assert.equal(m.filterRows(rows, { brand: "cited" }).length, 1);
    assert.equal(m.filterRows(rows, { brand: "none" })[0].query, "best rank tracker");
    assert.equal(m.filterRows(rows, { notTracked: true })[0].query, "best rank tracker");
    assert.equal(m.filterRows(rows, { coverage: "weak" }).length, 1);
    assert.equal(m.filterRows(rows, { search: "kw 3" })[0].query, "best rank tracker");
  });
});

describe("coverage by words", () => {
  it("terms: stop words out, crude stems in, once each", () => {
    assert.deepEqual(m.terms("What are the best SEO tools for tracking rankings in 2026?"), ["seo", "tool", "track", "ranking"]);
  });

  it("covered / weak / not covered from the best passage's share of the query's words", () => {
    const hits = [
      { url: "https://kelmio.example/x", headingPath: "Intro", content: "Nothing relevant here at all." },
      { url: "https://kelmio.example/tools", headingPath: "Rank tracking tools", content: "The SEO tools we use for tracking rankings." },
    ];
    const covered = m.coverageOf("k", "best SEO tools for tracking rankings", hits);
    assert.equal(covered.level, "covered");
    assert.equal(covered.url, "https://kelmio.example/tools");
    assert.equal(covered.heading, "Rank tracking tools");
    assert.equal(covered.terms, 4);
    const weak = m.coverageOf("k", "seo tools pricing comparison", hits);
    assert.equal(weak.level, "weak");
    const none = m.coverageOf("k", "kubernetes autoscaling", hits);
    assert.equal(none.level, "none");
    assert.equal(none.url, null);
    assert.equal(m.coverageOf("k", "seo tools", []).level, "none");
  });
});
