// Made-up samples in DataForSEO's shape (./fixtures/*.sample.json): the ChatGPT scraper's facts and its
// FanoutAnswer, Perplexity's null fan-out, Gemini's direct_url and start/end annotations highlighting sentences,
// and what coverage makes of ChatGPT's usual ONE long search. Nothing here calls anything.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import "./setup";

const a = await import("../answers");
const m = await import("../model");
const w = await import("../write");
const { buildFanoutQueriesPrompt } = await import("../../../llm-prompt/fanout");
const { toAnswer } = await import("../../../dataforseo/llm");
const { llmAnswerRange, LLM_SCRAPER_PRICE } = await import("../../../dataforseo/prices");
const { parseChatGpt, whoOf } = await import("../../visibility/parse");
const { groundedText } = await import("../../grounding/sentences");

type Env = { note: string; cost: number; result: never[] };
const here = path.dirname(fileURLToPath(import.meta.url));
const real = (name: string): Env => JSON.parse(readFileSync(path.join(here, "fixtures", `${name}.sample.json`), "utf8"));
const ctx = (domain: string, brand: string, cost = 0.004) => ({ id: "ans-real", scope: "s", keyword: "best seo tools for small business", who: whoOf(domain, brand), cost, createdAt: "2026-10-30T00:00:00.000Z" });

/** The one long search ChatGPT runs for that keyword. */
const LONG = "best SEO tools for small businesses 2026 comparison pricing features Rankwell Linkora Serpio NX Cairn Keyfinch Google Search Console";

describe("the ChatGPT scraper sample", () => {
  const env = real("chatgpt-scraper");

  it("is marked made up and cost the Live price", () => {
    assert.match(env.note, /^Made-up sample/);
    assert.equal(env.cost, LLM_SCRAPER_PRICE.live);
  });

  it("gives the facts: cited, named, position, the page without its tracking, one long search, 8 brands", () => {
    const f = parseChatGpt({ result: env.result }, whoOf("briskrank.example", "briskrank"));
    assert.deepEqual([f.a, f.c, f.m, f.p], [true, true, true, 10]);
    assert.deepEqual(f.y, ["https://www.briskrank.example/blog/data-export-for-an-online-store"]);
    assert.deepEqual(f.f, [LONG]);
    assert.equal(f.b?.length, 8, "the scraper's own answer has the brand list search_mentions' rows lacked");
    assert.equal(f.d?.length, 12);
    const absent = parseChatGpt({ result: env.result }, whoOf("kelmio.example", "kelmio"));
    assert.deepEqual([absent.a, absent.c, absent.m], [true, false, false]);
  });

  it("makes a FanoutAnswer", () => {
    const x = a.answerFromChatGpt({ result: env.result }, ctx("briskrank.example", "briskrank"));
    assert.equal(x.engine, "chatgpt");
    assert.ok(x.text.length > 0);
    assert.deepEqual(x.fanOut, [LONG]);
    assert.equal(x.citations.length, 12);
    assert.ok(x.citations.every((c) => !/utm_source/i.test(c.url)));
    assert.deepEqual(x.brand, { cited: true, mentioned: true, position: 10 });
    assert.equal(x.predicted, false);
  });
});

describe("the Perplexity sample: no searches reported", () => {
  const env = real("llm-perplexity");
  const res = env.result[0];

  it("fan_out_queries is null; it still gives an answer and citations", () => {
    assert.equal((res as unknown as { fan_out_queries: unknown }).fan_out_queries, null);
    const ans = toAnswer("perplexity", res);
    assert.deepEqual(ans.fanOut, []);
    const x = a.answerFromLlm("perplexity", ans, ctx("rankwell.example", "rankwell", env.cost));
    assert.deepEqual(x.fanOut, []);
    assert.ok(x.text.length > 500);
    assert.equal(x.citations.length, 10);
    assert.equal(x.brand.cited, true);
  });

  it("cost inside Sonar's range", () => {
    const r = llmAnswerRange("perplexity", "sonar");
    assert.ok(env.cost >= r.low && env.cost <= r.high, String(env.cost));
  });

  it("it is off by default, the card says it may not report, and no searches is never a blank", () => {
    assert.ok(!m.DEFAULT_FANOUT_ENGINES.includes("perplexity"));
    assert.match(m.PERPLEXITY_MAY_NOT_REPORT, /may not report its searches/);
    assert.equal(m.noSearchesText("perplexity"), "Perplexity didn't report its searches");
    assert.equal(m.noSearchesText("gemini"), "This answer listed no searches");
  });
});

describe("the Gemini sample", () => {
  const env = real("llm-gemini");
  const ans = toAnswer("gemini", env.result[0]);
  const x = a.answerFromLlm("gemini", ans, ctx("rankwell.example", "rankwell", env.cost));

  it("takes the page from direct_url, never Google's redirect", () => {
    assert.ok(ans.annotations.length > 20);
    assert.ok(ans.annotations.every((n) => !/vertexaisearch/.test(n.url)));
    assert.equal(ans.annotations[0].url, "https://alderpoint.example/notes-on-site-auditing/");
    assert.deepEqual(ans.fanOut, ["best seo tools for small business", "free seo tools for small business", "affordable seo tools for small business"]);
  });

  it("its start/end places highlight the sentences they back, each with its numbered sources", () => {
    const g = groundedText(x.text, x.citations, "alderpoint.example");
    assert.deepEqual(g.unplaced, []);
    assert.equal(g.sources.length, 10);
    assert.deepEqual(g.sources.filter((s) => s.you).map((s) => s.n), [1]);
    const runs = g.segments.filter((s) => s.cited.length && !s.marker);
    assert.ok(runs.length >= 10);
    assert.deepEqual(runs[0].cited, [1, 2]);
    assert.match(runs[0].text, /^Ask about price early, because rank tracking is harder to change later/);
    assert.equal(g.segments.map((s) => s.text).join(""), x.text, "the text is cut, never changed");
    // The first annotation's own place is the sentence, not a word of it.
    const first = ans.annotations[0];
    assert.equal(x.text.slice(first.start!, first.end!), x.text.slice(0, first.end!));
    assert.ok(first.end! > 100);
  });

  it("the real price: nearly all Google's grounding fee, inside the new range, and far past the old low end", () => {
    assert.equal(env.cost, 0.035778);
    const lite = llmAnswerRange("gemini", "gemini-2.5-flash-lite");
    assert.deepEqual([lite.low, lite.high, lite.tier], [0.03, 0.12, "Gemini Flash-Lite"]);
    assert.ok(env.cost >= lite.low && env.cost <= lite.high);
    const flash = llmAnswerRange("gemini", "gemini-2.5-flash");
    assert.deepEqual([flash.low, flash.high, flash.tier], [0.03, 0.15, "Gemini Flash"]);
    assert.deepEqual(llmAnswerRange("gemini", "gemini-3.5-flash-lite").tier, "Gemini Flash-Lite", "our default model");
  });
});

describe("coverage of ChatGPT's one long search", () => {
  const page = (content: string) => [{ url: "https://x.io/a", headingPath: "", content }];
  const level = (q: string, content: string) => m.coverageOf("k", q, page(content)).level;

  it("a page that plainly answers it, naming no competitor, is Covered", () => {
    const row = m.coverageOf("k", LONG, page("The best SEO tools for small businesses: a comparison of pricing and features."));
    assert.equal(row.level, "covered");
    assert.equal(row.matched, 7, "the count stays the plain count of words held");
    assert.equal(row.terms, 16);
    assert.ok(row.score >= m.COVERED_AT);
  });

  it("naming some competitors helps, a little", () => {
    const none = m.coverageOf("k", LONG, page("The best SEO tools for small businesses: a comparison of pricing and features."));
    const two = m.coverageOf("k", LONG, page("Rankwell and Linkora are the best SEO tools for small businesses: a comparison of pricing and features."));
    assert.ok(two.score > none.score);
  });

  it("missing a topic word is Weak, not Not covered", () => {
    assert.equal(level(LONG, "SEO tools for small business, with pricing and features."), "weak");
  });

  it("a page that only lists the names, or only one of them, does not cover it", () => {
    assert.equal(level(LONG, "Rankwell Linkora Serpio NX Cairn Keyfinch Google Search Console"), "none");
    assert.equal(level(LONG, "Google Search Console shows your ranking for SEO tools."), "none");
    assert.equal(level(LONG, "A page about baking bread."), "none");
  });

  it("all in lower case, the names can't be told apart: the score is out of 12, so a plain answer reads Weak, not Not covered", () => {
    const row = m.coverageOf("k", LONG.toLowerCase(), page("SEO tools for small business, with pricing and features."));
    assert.equal(row.level, "weak");
    assert.equal(row.score, Math.round((6 / m.LONG_QUERY_OUT_OF) * 100) / 100);
  });

  it("all in Title Case, capitals say nothing: every word counts", () => {
    const title = "Best Seo Tools For Small Businesses Comparison Pricing Features Rankwell Linkora Serpio Keyfinch";
    const want = m.terms(title);
    assert.ok(want.length >= m.LONG_QUERY_TERMS);
    const weights = m.weighTerms(title, want, m.terms);
    assert.ok(want.every((t) => weights.weight(t) === 1));
  });

  it("a real short query is unchanged: every word counts 1, out of all of them", () => {
    for (const q of ["best seo tools for small business", "best shoe for standing all day", "shoe cushioning", "Rankwell vs Linkora pricing"]) {
      const want = m.terms(q);
      assert.ok(want.length < m.LONG_QUERY_TERMS, q);
      const weights = m.weighTerms(q, want, m.terms);
      assert.equal(weights.long, false);
      assert.equal(weights.outOf, want.length);
      assert.ok(want.every((t) => weights.weight(t) === 1));
    }
    const short = m.coverageOf("k", "Rankwell vs Linkora pricing", page("Rankwell pricing explained."));
    assert.equal(short.score, 0.67, "2 of 3, as ever");
    assert.equal(short.level, "weak");
  });
});

describe("the long search in the hand-offs", () => {
  it("Write keeps it whole", () => {
    const text = w.queriesPrompt([LONG], "kelmio.example", () => true)!;
    assert.ok(text.includes(LONG));
  });

  it("the LLM prompt's table keeps it whole", () => {
    const doc = buildFanoutQueriesPrompt({ site: "kelmio.example", at: "2026-10-30T00:00:00.000Z", filter: "", queries: [{ query: LONG, engines: ["ChatGPT"], predictedOnly: false, keywords: ["best seo tools"], keywordCount: 1, brand: "absent", coverage: "Covered", page: null, heading: null }] });
    assert.ok(doc.markdown.includes(LONG));
  });
});
