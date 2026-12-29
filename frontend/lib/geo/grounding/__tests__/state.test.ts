// The pool (ChatGPT's search_results kept as CheckFacts.g) and the four grounding states, read
// against made-up samples in DataForSEO's shape.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp } from "./setup";

const parse = await import("../../visibility/parse");
const { groundingOfFacts, groundingOfAnswer, platformOfEngine } = await import("../state");
const { buildRows, summarize, queryGroundingRows, poolOfFacts, poolOfAnswer, isFixable } = await import("../rows");
import type { FanoutAnswer } from "../../fanout/types";
import type { CheckFacts, VisKeyword } from "../../visibility/types";

const chatgpt = () => madeUp<{ tasks: { result: Record<string, unknown>[] }[] }>("vis:chatgpt-scraper-task-get-advanced");

describe("the pool: ChatGPT's search_results, kept small", () => {
  it("the sample: one page read (openalmanac), not cited; the cited pages are not in search_results", () => {
    const f = parse.parseChatGpt(chatgpt(), parse.whoOf("kelmio.example", "kelmio"));
    assert.deepEqual(f.g, { n: 1, y: [], o: ["openalmanac.example"] });
  });

  it("your page in the pool: its URL kept (utm_source stripped) → Retrieved, not cited", () => {
    const f = parse.parseChatGpt(chatgpt(), parse.whoOf("openalmanac.example", "openalmanac"));
    assert.equal(f.c, false);
    assert.deepEqual(f.g?.y, ["https://www.openalmanac.example/biography/water-temperature-for-light-roasts"]);
    const g = groundingOfFacts("chatgpt", f, "openalmanac.example")!;
    assert.equal(g.state, "retrieved");
    assert.equal(g.yourUrl, "https://www.openalmanac.example/biography/water-temperature-for-light-roasts");
    assert.equal(g.pool, 1);
    assert.deepEqual(g.citedInstead.map((c) => c.d), ["en.wikipedia.org", "brewhistory.example", "circuitweekly.example", "cityreader.example"]);
  });

  it("cited beats everything; not in a known pool → Not retrieved", () => {
    const cited = groundingOfFacts("chatgpt", parse.parseChatGpt(chatgpt(), parse.whoOf("brewhistory.example", "brewhistory")), "brewhistory.example")!;
    assert.equal(cited.state, "cited");
    assert.equal(cited.position, 2);
    assert.equal(cited.yourUrl, "https://www.brewhistory.example/best-pour-over-brews-for-a-slow-morning/water-temperature-for-light-roasts");
    assert.ok(!cited.citedInstead.some((c) => c.d === "brewhistory.example"));
    const absent = groundingOfFacts("chatgpt", parse.parseChatGpt(chatgpt(), parse.whoOf("kelmio.example", "kelmio")), "kelmio.example")!;
    assert.equal(absent.state, "not_retrieved");
    assert.equal(absent.why, null);
  });

  it("no search_results → n 0 → Not known (no search), never Not retrieved", () => {
    const sample = chatgpt();
    delete sample.tasks[0].result[0].search_results;
    const f = parse.parseChatGpt(sample, parse.whoOf("kelmio.example", "kelmio"));
    assert.deepEqual(f.g, { n: 0, y: [], o: [] });
    const g = groundingOfFacts("chatgpt", f, "kelmio.example")!;
    assert.equal(g.state, "unknown");
    assert.equal(g.why, "no_search");
  });

  it("a check from before the pool was kept (no g) → Not known: re-check to see", () => {
    const { g: _drop, ...old } = parse.parseChatGpt(chatgpt(), parse.whoOf("kelmio.example", "kelmio"));
    const g = groundingOfFacts("chatgpt", old as CheckFacts, "kelmio.example")!;
    assert.equal(g.state, "unknown");
    assert.equal(g.why, "old_check");
  });

  it("platforms without a pool (Gemini scraper, AI Mode, AI Overviews) are Not known unless cited", () => {
    const gem = parse.parseGemini(madeUp("vis:gemini-scraper-task-get-advanced"), parse.whoOf("kelmio.example", "kelmio"));
    assert.equal(gem.g, undefined);
    for (const p of ["gemini", "ai_mode", "ai_overview", "claude", "perplexity"] as const) {
      const g = groundingOfFacts(p, gem, "kelmio.example")!;
      assert.equal(g.state, "unknown", p);
      assert.equal(g.why, "no_pool", p);
    }
    const citedDomain = gem.d[0].d;
    const mine = parse.parseGemini(madeUp("vis:gemini-scraper-task-get-advanced"), parse.whoOf(citedDomain, citedDomain.split(".")[0]));
    assert.equal(groundingOfFacts("gemini", mine, citedDomain)!.state, "cited");
  });

  it("no AI answer → no grounding row", () => {
    assert.equal(groundingOfFacts("chatgpt", parse.noAnswer(), "kelmio.example"), null);
  });

  it("a hostile pool stays small: 5,000 results → ≤ 5 of yours, ≤ 20 other domains, URLs clipped", () => {
    const sample = chatgpt();
    const r = sample.tasks[0].result[0];
    r.search_results = Array.from({ length: 5000 }, (_, i) => ({ type: "chatgpt_search_result", url: `https://${i % 2 ? "kelmio.example" : `site${i}.com`}/${"x".repeat(i === 1 ? 100_000 : 3)}${i}`, domain: i % 2 ? "kelmio.example" : `site${i}.com` }));
    const f = parse.parseChatGpt(sample, parse.whoOf("kelmio.example", "kelmio"));
    assert.equal(f.g!.n, 5000);
    assert.equal(f.g!.y.length, 5);
    assert.ok(f.g!.y.every((u) => u.length <= 300));
    assert.equal(f.g!.o.length, 20);
    assert.ok(JSON.stringify(f.g).length < 3000);
  });
});

const answer = (over: Partial<FanoutAnswer>): FanoutAnswer => ({
  id: "a1",
  scope: "kelmio.example",
  keyword: "seo audit tool",
  engine: "chatgpt",
  model: null,
  text: "Use a crawler. ([rival.com](https://rival.com/x))",
  fanOut: ["best seo audit tool"],
  citations: [{ url: "https://rival.com/x", domain: "rival.com", title: null, start: 15, end: 48 }],
  pool: [{ url: "https://rival.com/x", domain: "rival.com" }, { url: "https://www.kelmio.example/audit", domain: "www.kelmio.example" }],
  brand: { cited: false, mentioned: false, position: null },
  predicted: false,
  cost: 0.004,
  createdAt: "2026-10-29T10:00:00.000Z",
  ...over,
});

describe("on-demand answers (FanoutAnswer)", () => {
  it("in the pool, not cited → Retrieved, not cited, with your pool URL", () => {
    const g = groundingOfAnswer(answer({}), "kelmio.example")!;
    assert.equal(g.state, "retrieved");
    assert.equal(g.yourUrl, "https://www.kelmio.example/audit");
    assert.equal(g.pool, 2);
    assert.deepEqual(g.citedInstead, [{ d: "rival.com", p: 1, u: "https://rival.com/x" }]);
  });

  it("cited by a citation's domain even when the stored brand flag says no; position by distinct URL order", () => {
    const g = groundingOfAnswer(answer({ citations: [{ url: "https://rival.com/x", domain: "rival.com", title: null, start: null, end: null }, { url: "https://rival.com/x?utm_source=chatgpt.com", domain: "rival.com", title: null, start: null, end: null }, { url: "https://kelmio.example/a", domain: "kelmio.example", title: null, start: null, end: null }] }), "kelmio.example")!;
    assert.equal(g.state, "cited");
    assert.equal(g.position, 2);
  });

  it("an LLM Responses answer has no pool → Not known; ChatGPT with an empty pool → no search", () => {
    assert.equal(groundingOfAnswer(answer({ engine: "claude", pool: [] }), "kelmio.example")!.why, "no_pool");
    assert.equal(groundingOfAnswer(answer({ pool: [] }), "kelmio.example")!.why, "no_search");
  });

  it("Google's predicted list is never grounded", () => {
    assert.equal(groundingOfAnswer(answer({ engine: "google_predicted", predicted: true, text: "", citations: [] }), "kelmio.example"), null);
    assert.equal(platformOfEngine("google_predicted"), null);
  });
});

const kw = (key: string, impressions: number | null): VisKeyword => ({ key, keyword: key, sources: ["gsc"], branded: false, lang: null, impressions, clicks: null, position: null, checkedImpressions: null, volume: null, rank: null, url: null, aioCited: null });

describe("the table: rows, summary, filters, sort", () => {
  const facts = (over: Partial<CheckFacts>): CheckFacts => ({ a: true, c: false, m: false, p: null, y: [], d: [{ d: "rival.com", p: 1, u: "https://rival.com/x" }], x: "An answer.", ...over });
  const checks = [
    { platform: "chatgpt" as const, key: "seo audit tool", facts: facts({ g: { n: 4, y: ["https://kelmio.example/a"], o: [] } }), at: "2026-10-28T00:00:00.000Z" },
    { platform: "chatgpt" as const, key: "crawl budget", facts: facts({ g: { n: 4, y: [], o: ["x.com"] } }), at: "2026-10-28T00:00:00.000Z" },
    { platform: "gemini" as const, key: "crawl budget", facts: facts({}), at: "2026-10-28T00:00:00.000Z" },
    { platform: "ai_mode" as const, key: "crawl budget", facts: facts({ c: true, p: 2, y: ["https://kelmio.example/c"] }), at: "2026-10-28T00:00:00.000Z" },
    { platform: "ai_overview" as const, key: "no answer", facts: { ...facts({}), a: false }, at: "2026-10-28T00:00:00.000Z" },
  ];
  const keywords = new Map([kw("seo audit tool", 900), kw("crawl budget", 50)].map((k) => [k.key, k] as const));

  it("one row per keyword × platform with an answer; a newer on-demand answer replaces the check", () => {
    const rows = buildRows({ checks, answers: [answer({ createdAt: "2026-10-29T00:00:00.000Z" })], keywords, target: "kelmio.example" });
    assert.equal(rows.length, 4);
    const chat = rows.find((r) => r.id === "chatgpt:seo audit tool")!;
    assert.equal(chat.source, "answer");
    assert.equal(chat.answerId, "a1");
    assert.equal(chat.yourUrl, "https://www.kelmio.example/audit");
    assert.equal(chat.impressions, 900);
    // An older answer does not replace a newer check, but the detail can still show it.
    const older = buildRows({ checks, answers: [answer({ createdAt: "2026-10-01T00:00:00.000Z" })], keywords, target: "kelmio.example" });
    const kept = older.find((r) => r.id === "chatgpt:seo audit tool")!;
    assert.equal(kept.source, "check");
    assert.equal(kept.answerId, "a1");
    assert.equal(kept.yourUrl, "https://kelmio.example/a");
  });

  it("summary counts each state per platform, in platform order", () => {
    const s = summarize(buildRows({ checks, answers: [], keywords, target: "kelmio.example" }));
    assert.deepEqual(
      s.map((x) => [x.platform, x.cited, x.retrieved, x.notRetrieved, x.unknown, x.total]),
      [
        ["ai_mode", 1, 0, 0, 0, 1],
        ["chatgpt", 0, 1, 1, 0, 2],
        ["gemini", 0, 0, 0, 1, 1],
      ],
    );
  });

  it("filters (platform, state, fixable, search by keyword or competitor) and sorts", () => {
    const rows = buildRows({ checks, answers: [], keywords, target: "kelmio.example" });
    assert.equal(queryGroundingRows(rows, { state: "fixable" }).length, 2);
    assert.ok(queryGroundingRows(rows, { state: "fixable" }).every(isFixable));
    assert.equal(queryGroundingRows(rows, { platform: "gemini" }).length, 1);
    assert.equal(queryGroundingRows(rows, { search: "rival" }).length, 4);
    assert.equal(queryGroundingRows(rows, { search: "CRAWL" }).length, 3);
    assert.deepEqual(queryGroundingRows(rows, { sort: "state", dir: "desc" }).map((r) => r.state), ["cited", "retrieved", "not_retrieved", "unknown"]);
    assert.deepEqual(queryGroundingRows(rows, { sort: "impressions", dir: "asc" }).map((r) => r.impressions), [50, 50, 50, 900]);
  });

  it("pool vs cited for the detail: cited by position, then read-not-cited with yours first", () => {
    const { pool, poolKnown } = poolOfFacts(facts({ d: [{ d: "rival.com", p: 1, u: "https://rival.com/x" }], g: { n: 3, y: ["https://kelmio.example/a"], o: ["kelmio.example", "other.org"] } }), "kelmio.example");
    assert.equal(poolKnown, true);
    assert.deepEqual(pool.map((p) => [p.domain, p.position, p.you]), [["rival.com", 1, false], ["kelmio.example", null, true], ["other.org", null, false]]);
    assert.equal(poolOfFacts(facts({}), "kelmio.example").poolKnown, false);
    const fromAnswer = poolOfAnswer(answer({}), "kelmio.example");
    assert.deepEqual(fromAnswer.pool.map((p) => [p.domain, p.position, p.you]), [["rival.com", 1, false], ["kelmio.example", null, true]]);
  });
});
