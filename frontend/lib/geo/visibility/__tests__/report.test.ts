// The report's numbers from a run's facts: share of citations, gaps, your cited pages, fan-out
// ideas, the Search Console overlay, sorting the big table, the trend — and the cost math (exact
// count × platforms × price, both "Top N" and "All N" totals, Labs inside them, balance refusal).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./setup";

const report = await import("../report");
const cost = await import("../cost");
const { mergeKeywords } = await import("../keywords");
const { usd } = await import("../../../dataforseo/prices");

const f = (cited: string[], you: number | null, opts: { m?: boolean; fo?: string[]; a?: boolean } = {}) => {
  const d = cited.map((x, i) => ({ d: x, p: i + 1, u: `https://${x}/p${i}` }));
  return { a: opts.a ?? true, c: you != null, m: !!opts.m, p: you, y: you != null ? [`https://kelmio.example/guide`] : [], d, x: "…", f: opts.fo };
};

const facts = [
  { platform: "ai_mode" as const, key: "a", facts: f(["kelmio.example", "rival.com"], 1) },
  { platform: "ai_mode" as const, key: "b", facts: f(["rival.com", "other.org"], null, { m: true }) },
  { platform: "chatgpt" as const, key: "a", facts: f(["rival.com", "kelmio.example"], 2, { fo: ["a guide", "seo basics"] }) },
  { platform: "chatgpt" as const, key: "b", facts: f(["rival.com"], null, { fo: ["seo basics"] }) },
  { platform: "chatgpt" as const, key: "c", facts: f([], null, { a: false }) },
];
const keywords = mergeKeywords(
  new Map(),
  [
    { keyword: "a", source: "gsc", impressions: 100, clicks: 5, position: 3 },
    { keyword: "b", source: "gsc", impressions: 900, clicks: 1, position: 2 },
    { keyword: "c", source: "gsc", impressions: 10, clicks: 0, position: 40 },
    { keyword: "seo basics", source: "paste" },
  ],
  ["kelmio"],
);

describe("summary", () => {
  const s = report.summarize({ runId: "r", at: "2026-10-28T00:00:00Z", target: "kelmio.example", platforms: ["ai_mode", "chatgpt"], keywordCount: 3, facts, statuses: [{ platform: "chatgpt", status: "failed" }] });

  it("counts cited / mentioned / absent / no answer per platform", () => {
    const am = s.platforms.find((p) => p.platform === "ai_mode")!;
    assert.deepEqual([am.checked, am.cited, am.mentioned, am.absent, am.noAnswer], [2, 1, 1, 0, 0]);
    const cg = s.platforms.find((p) => p.platform === "chatgpt")!;
    assert.deepEqual([cg.checked, cg.cited, cg.absent, cg.noAnswer, cg.failed], [3, 1, 1, 1, 1]);
    assert.equal(cg.avgPosition, 2);
  });

  it("share of citations: answers citing you over every (answer, domain) pair", () => {
    // 7 citations in all: kelmio 2, rival 4, other 1.
    assert.equal(s.totalCitations, 7);
    assert.equal(s.overall.share, Math.round((2 / 7) * 1e4) / 1e4);
    assert.deepEqual(s.topDomains.map((d) => [d.domain, d.citations, d.isYou]), [["rival.com", 4, false], ["kelmio.example", 2, true], ["other.org", 1, false]]);
    assert.equal(s.overall.keywordsCited, 1);
  });
});

describe("gaps, pages, ideas, overlay", () => {
  it("gap list: a competitor cited where you are not, most impressions first; no-answer rows left out", () => {
    const gaps = report.gapRows(facts, keywords, "kelmio.example");
    assert.deepEqual(gaps.map((g) => [g.keyword, g.platform]), [["b", "ai_mode"], ["b", "chatgpt"]]);
    assert.deepEqual(gaps[0].competitors.map((c) => c.d), ["rival.com", "other.org"]);
  });

  it("your cited pages, and ChatGPT's fan-out queries (tracked or not)", () => {
    const pages = report.citedPages(facts, keywords);
    assert.deepEqual(pages.map((p) => [p.url, p.citations, p.keywords]), [["https://kelmio.example/guide", 2, 1]]);
    const ideas = report.fanOutIdeas(facts, keywords);
    assert.deepEqual(ideas.map((i) => [i.query, i.count, i.tracked]), [["seo basics", 2, true], ["a guide", 1, false]]);
  });

  it("rows, the 'ranks but uncited' overlay, and sorting by a platform column", () => {
    const checks = facts.map((x) => ({ platform: x.platform, key: x.key, status: "done", state: report.stateOf(x.facts), position: x.facts.p }));
    const rows = report.keywordRows({ keywords: [...keywords.values()], checks });
    assert.equal(rows.length, 3, "a keyword outside the run is not a row");
    const b = rows.find((r) => r.key === "b")!;
    assert.equal(report.rankButUncited(b), true, "position 2 in Search Console, cited nowhere");
    assert.equal(report.rankButUncited(rows.find((r) => r.key === "a")!), false);
    const sorted = report.sortKeywordRows(rows, "chatgpt", "desc").map((r) => r.key);
    assert.deepEqual(sorted, ["a", "b", "c"]);
    assert.deepEqual(report.sortKeywordRows(rows, "impressions", "desc").map((r) => r.key), ["b", "a", "c"]);
    const pg = report.pageOf(Array.from({ length: 5_123 }, (_, i) => i), 52, 100);
    assert.deepEqual([pg.page, pg.pages, pg.rows.length, pg.rows[0]], [52, 52, 23, 5100]);
  });

  it("trend: one point per finished run, oldest first", () => {
    const s1 = report.summarize({ runId: "1", at: "x", target: "kelmio.example", platforms: ["ai_mode"], keywordCount: 2, facts: facts.slice(0, 2), statuses: [] });
    const s2 = report.summarize({ runId: "2", at: "y", target: "kelmio.example", platforms: ["ai_mode"], keywordCount: 2, facts: [facts[0], { ...facts[1], facts: f(["kelmio.example"], 1) }], statuses: [] });
    const t = report.trendOf([
      { id: "2", createdAt: "2026-10-27", kind: "changed", keywordCount: 2, status: "done", summary: s2 },
      { id: "1", createdAt: "2026-10-20", kind: "all", keywordCount: 2, status: "done", summary: s1 },
      { id: "3", createdAt: "2026-10-28", kind: "all", keywordCount: 2, status: "running", summary: null },
    ]);
    assert.deepEqual(t.map((p) => [p.runId, p.byPlatform.ai_mode!.cited]), [["1", 1], ["2", 2]]);
  });
});

describe("cost", () => {
  const four = ["ai_mode", "ai_overview", "chatgpt", "gemini"] as const;

  it("keywords × platforms × price, as in the plan's tables", () => {
    assert.equal(cost.estimateRun({ keywords: 100, platforms: [...four], queue: "standard" }).total, 0.48);
    assert.equal(cost.estimateRun({ keywords: 100, platforms: [...four], queue: "priority" }).total, 0.96);
    assert.equal(cost.estimateRun({ keywords: 10_000, platforms: [...four], queue: "standard" }).total, 48);
    assert.equal(cost.estimateRun({ keywords: 1_000, platforms: ["ai_mode", "ai_overview"], queue: "standard" }).total, 2.4);
    assert.equal(cost.perKeyword([...four], "standard"), 0.0048);
  });

  it("skipped checks are not charged; Claude and Perplexity are an estimate; Labs is inside the total", () => {
    const e = cost.estimateRun({ keywords: 100, platforms: ["ai_mode", "claude"], queue: "standard", skipped: { ai_mode: 10 }, labsKeywords: 100 });
    assert.equal(e.lines[0].checks, 90);
    assert.equal(e.lines[0].total, 0.108);
    assert.equal(e.lines[1].estimate, true);
    // No model named: the cheapest family (Haiku), $0.02–$0.10 per answer.
    assert.equal(e.lines[1].total, 10);
    assert.equal(e.lines[1].totalLow, 2);
    assert.equal(e.labs!.cost, 0.024);
    assert.equal(e.total, 10.132);
    assert.equal(e.low, 2.132);
    assert.equal(e.estimated, true);
    // An Opus-class model is quoted at its own (much higher) range.
    const opus = cost.estimateRun({ keywords: 10, platforms: ["claude"], queue: "standard", models: { claude: "claude-opus-5" } });
    assert.deepEqual([opus.low, opus.total], [2.5, 10]);
    assert.match(cost.costCardText(opus, { target: "x.com" }).detail, /Claude \(claude-opus-5\): 10 × \$0\.25–\$1\.00 per answer \(estimate\) = \$2\.50–\$10\.00/);
  });

  it("the two options and the approval card text", () => {
    const top = cost.estimateRun({ keywords: 100, platforms: [...four], queue: "standard" });
    const all = cost.estimateRun({ keywords: 8_412, platforms: [...four], queue: "standard" });
    assert.equal(cost.optionLine("Top 100 keywords", top), "Top 100 keywords · 4 platforms · Standard — $0.48");
    assert.equal(cost.optionLine("All 8,412 keywords", all), "All 8,412 keywords · 4 platforms · Standard — $40.38");
    const card = cost.costCardText(top, { target: "kelmio.example", balance: 12.5 });
    assert.equal(card.title, "Check 100 keywords for kelmio.example on 4 AI platforms · $0.48, Standard queue");
    assert.match(card.detail, /Google AI Mode: 100 × \$0\.0012 = \$0\.12/);
    assert.match(card.detail, /Total: \$0\.48/);
    assert.match(card.detail, /DataForSEO balance: \$12\.50/);
  });

  it("refuses what the balance cannot cover", () => {
    assert.deepEqual(cost.balanceCovers(0.3, 0.48), { ok: false, short: 0.18 });
    assert.deepEqual(cost.balanceCovers(5, 0.48), { ok: true, short: 0 });
    assert.deepEqual(cost.balanceCovers(null, 0.48), { ok: true, short: 0 });
  });

  it("formats sub-cent prices without losing them", () => {
    assert.deepEqual(
      [usd(0.0012), usd(0.01212), usd(0.06), usd(0.48), usd(0.5), usd(0.504), usd(40.3776), usd(1240)],
      ["$0.0012", "$0.0121", "$0.06", "$0.48", "$0.50", "$0.504", "$40.38", "$1,240.00"],
    );
  });
});
