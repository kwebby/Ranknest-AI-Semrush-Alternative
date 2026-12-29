// "Get fan-out for a keyword" end to end with every engine stubbed (made-up samples in DataForSEO's shape, a fake
// AI model): nothing is sent unless the approved total is today's price, every answer is stored for
// the Grounding page, its fan-out lands in the Queries table with the answer's brand state, and one
// engine failing fails that engine only.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { madeUp } from "./setup";

const svc = await import("../service");
const store = await import("../store");
const { LLM_SCRAPER_PRICE, llmAnswerRange, roundUsd } = await import("../../../dataforseo/prices");

const scraper = madeUp<{ tasks: { result: unknown[] }[] }>("chatgpt-scraper-task-get-advanced").tasks[0].result;
const MARKET = { locationName: "United States", languageCode: "en" };

function stub(over: Partial<Parameters<typeof svc.setFanoutTestDeps>[0] & object> = {}) {
  const calls = { chatgpt: 0, llm: 0, ai: 0, sent: [] as unknown[] };
  svc.setFanoutTestDeps({
    dfsReady: async () => true,
    ai: async () => ({ ready: true, label: "Claude plan", plan: true }),
    model: async (e) => (e === "claude" ? "claude-haiku-4-5" : e === "gemini" ? "gemini-2.5-flash" : "sonar"),
    chatgpt: async (payload) => {
      calls.chatgpt++;
      calls.sent.push(payload);
      return { result: { result: scraper }, cost: 0.004 };
    },
    llm: async () => {
      calls.llm++;
      return { model: "claude-haiku-4-5", answer: "Wikipedia says to pour slowly and wait.", sources: [{ url: "https://en.wikipedia.org/wiki/Grind_size_for_a_first_try", title: "Pour over coffee" }], annotations: [{ url: "https://en.wikipedia.org/wiki/Grind_size_for_a_first_try", title: "Pour over coffee", start: 0, end: 9 }], fanOut: ["einstein nobel prize", "pour over coffee history"], cost: 0.03 };
    },
    complete: async () => {
      calls.ai++;
      return '{"queries":[{"query":"pour over kettle","type":"related"},{"query":"pour over vs french press","type":"comparative"}]}';
    },
    now: () => new Date("2026-10-29T12:00:00.000Z"),
    ...over,
  });
  return calls;
}

afterEach(() => svc.setFanoutTestDeps(null));

describe("the card's price is what is sent", () => {
  it("quotes every engine and the total of the high ends", async () => {
    stub();
    const q = await svc.quoteFanout(["chatgpt", "claude", "google_predicted"]);
    assert.equal(q.high, roundUsd(LLM_SCRAPER_PRICE.live + llmAnswerRange("claude", "claude-haiku-4-5").high));
    assert.equal(q.aiCalls, 1);
    assert.match(q.lines[2].price, /^1 AI call on your Claude plan · about [\d,]+ tokens/);
  });

  it("a stale total, an unapproved AI call or an engine that cannot run sends nothing", async () => {
    const calls = stub();
    const base = { scope: "svc.example", target: "en.wikipedia.org", keyword: "pour over coffee", market: MARKET };
    await assert.rejects(svc.runFanout({ ...base, engines: ["chatgpt"], approvedHigh: 0.001, approvedAi: false }), (e: Error & { code?: string }) => e.code === "price_changed");
    await assert.rejects(svc.runFanout({ ...base, engines: ["google_predicted"], approvedHigh: 0, approvedAi: false }), (e: Error & { code?: string }) => e.code === "not_approved");
    await assert.rejects(svc.runFanout({ ...base, engines: [], approvedHigh: 0, approvedAi: false }), (e: Error & { code?: string }) => e.code === "no_engines");
    await assert.rejects(svc.runFanout({ ...base, keyword: "  ", engines: ["chatgpt"], approvedHigh: 0.004, approvedAi: false }), (e: Error & { code?: string }) => e.code === "no_keyword");
    stub({ dfsReady: async () => false });
    await assert.rejects(svc.runFanout({ ...base, engines: ["chatgpt"], approvedHigh: 0.004, approvedAi: false }), (e: Error & { code?: string }) => e.code === "not_ready");
    assert.deepEqual([calls.chatgpt, calls.llm, calls.ai], [0, 0, 0]);
  });
});

describe("an approved run", () => {
  it("asks each engine, stores every answer and records its fan-out with the brand state", async () => {
    const calls = stub();
    const q = await svc.quoteFanout(["chatgpt", "claude", "google_predicted"]);
    const out = await svc.runFanout({ scope: "svc.example", target: "en.wikipedia.org", brand: "wikipedia", keyword: "Pour over coffee", engines: ["chatgpt", "claude", "google_predicted"], market: MARKET, approvedHigh: q.high, approvedAi: true });
    assert.deepEqual([calls.chatgpt, calls.llm, calls.ai], [1, 1, 1]);
    assert.deepEqual(out.failed, []);
    assert.deepEqual(out.answers.map((a) => a.engine), ["chatgpt", "claude", "google_predicted"]);
    assert.equal(out.cost, roundUsd(0.004 + 0.03));
    assert.equal((calls.sent[0] as { force_web_search: boolean }).force_web_search, true);

    const stored = await store.listFanoutAnswers("svc.example", "pour over coffee");
    assert.equal(stored.length, 3);
    const claude = stored.find((a) => a.engine === "claude")!;
    assert.deepEqual(claude.citations[0], { url: "https://en.wikipedia.org/wiki/Grind_size_for_a_first_try", domain: "en.wikipedia.org", title: "Pour over coffee", start: 0, end: 9 });

    const hits = await store.listHits("svc.example");
    const bio = hits.filter((h) => h.qkey === "pour over coffee history").map((h) => [h.engine, h.brand]).sort();
    assert.deepEqual(bio, [["chatgpt", "cited"], ["claude", "cited"]]);
    const predicted = hits.find((h) => h.qkey === "pour over vs french press")!;
    assert.equal(predicted.engine, "google_predicted");
    assert.equal(predicted.brand, "none");
    assert.equal(predicted.kind, "comparative");
  });

  it("one engine failing fails that engine only, in plain words", async () => {
    stub({ llm: async () => Promise.reject(new Error("dataforseo 402: Payment Required")), complete: async () => "no json here" });
    const q = await svc.quoteFanout(["chatgpt", "perplexity", "google_predicted"]);
    const out = await svc.runFanout({ scope: "svc2.example", target: "kelmio.example", keyword: "rank tracker", engines: ["chatgpt", "perplexity", "google_predicted"], market: MARKET, approvedHigh: q.high, approvedAi: true });
    assert.deepEqual(out.answers.map((a) => a.engine), ["chatgpt"]);
    assert.deepEqual(out.failed.map((f) => f.engine), ["perplexity", "google_predicted"]);
    assert.match(out.failed[0].message, /balance is too low/);
    assert.match(out.failed[1].message, /did not return the list/);
    assert.equal((await store.listFanoutAnswers("svc2.example")).length, 1);
  });
});

describe("a paid answer survives a database that refuses it", () => {
  it("keeps every engine's answer, says which went unsaved, and saves the ones it can", async () => {
    const { pg } = await import("../../../db/pg");
    const client = (await pg())!;
    stub();
    const q = await svc.quoteFanout(["chatgpt", "perplexity"]);
    // The searches' table broken: the answers still save, and the run says nothing went unsaved.
    await client.query("ALTER TABLE fanout_queries RENAME COLUMN kind TO kind_broken");
    try {
      const out = await svc.runFanout({ scope: "svc-broken1.example", target: "kelmio.example", keyword: "rank tracker", engines: ["chatgpt", "perplexity"], approvedHigh: q.high, approvedAi: false, market: MARKET });
      assert.deepEqual(out.answers.map((a) => a.engine), ["chatgpt", "perplexity"]);
      assert.deepEqual(out.unsaved, []);
      assert.equal((await store.listFanoutAnswers("svc-broken1.example")).length, 2);
    } finally {
      await client.query("ALTER TABLE fanout_queries RENAME COLUMN kind_broken TO kind");
    }
    // The answers' table broken: nothing throws, both answers come back, both are named unsaved.
    await client.query("ALTER TABLE fanout_answers RENAME TO fanout_answers_broken");
    try {
      const out = await svc.runFanout({ scope: "svc-broken2.example", target: "kelmio.example", keyword: "rank tracker", engines: ["chatgpt", "perplexity"], approvedHigh: q.high, approvedAi: false, market: MARKET });
      assert.deepEqual(out.answers.map((a) => a.engine), ["chatgpt", "perplexity"]);
      assert.deepEqual(out.unsaved, ["chatgpt", "perplexity"]);
      assert.ok(out.cost > 0);
    } finally {
      await client.query("ALTER TABLE fanout_answers_broken RENAME TO fanout_answers");
    }
  });
});

describe("hard cases", () => {
  it("an LLM Responses answer is held to the output the price assumes", async () => {
    const seen: unknown[] = [];
    stub({ llm: async (_p, opts) => (seen.push(opts), { answer: "a", fanOut: [], cost: 0.01 }) });
    const q = await svc.quoteFanout(["claude"]);
    await svc.runFanout({ scope: "l2.example", target: "kelmio.example", keyword: "x", engines: ["claude"], market: MARKET, approvedHigh: q.high, approvedAi: false });
    const { ANSWER_MAX_OUTPUT_TOKENS } = await import("../answers");
    assert.equal((seen[0] as { maxOutputTokens: number }).maxOutputTokens, ANSWER_MAX_OUTPUT_TOKENS);
    assert.equal(ANSWER_MAX_OUTPUT_TOKENS, 1500);
  });

  it("nothing runs where nobody can be asked", async () => {
    const calls = stub();
    const { withoutSpend } = await import("../../../ai/no-spend");
    await assert.rejects(
      withoutSpend(() => svc.runFanout({ scope: "l3.example", target: "kelmio.example", keyword: "x", engines: ["chatgpt"], market: MARKET, approvedHigh: 0.004, approvedAi: false })),
      (e: Error & { code?: string }) => e.code === "unattended",
    );
    assert.equal(calls.chatgpt, 0);
  });

  it("an outage is said in plain words, never the provider's body", async () => {
    stub({ chatgpt: async () => Promise.reject(new Error("dataforseo 500: upstream down <html>")), llm: async () => Promise.reject(new Error("dataforseo task 40501: Invalid Field: 'model'")) });
    const q = await svc.quoteFanout(["chatgpt", "claude"]);
    const out = await svc.runFanout({ scope: "l6.example", target: "kelmio.example", keyword: "x", engines: ["chatgpt", "claude"], market: MARKET, approvedHigh: q.high, approvedAi: false });
    assert.equal(out.failed[0].message, "DataForSEO is having trouble right now. Nothing more was sent; try again in a few minutes.");
    assert.equal(out.failed[1].message, "DataForSEO refused it (code 40501). Nothing more was sent.");
    assert.ok(out.failed.every((f) => !/upstream|<html>/.test(f.message)));
  });
});
