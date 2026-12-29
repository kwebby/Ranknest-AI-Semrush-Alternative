// Claude and Perplexity checks in AI Visibility (LLM Responses, not queued) keep the answer's fan-out
// in CheckFacts `f` — clipped and capped as ChatGPT's — and the runner's hand-off records it, so the
// Queries tab shows those engines' real fan-out for tracked keywords. The answers are DataForSEO's
// Claude sample, read through lib/dataforseo/llm.ts as the real runner does.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp } from "./setup";

const vis = await import("../../visibility/store");
const runner = await import("../../visibility/runner");
const store = await import("../store");
const { parseLlmAnswer, whoOf } = await import("../../visibility/parse");
const { mergeKeywords, brandTermsFor } = await import("../../visibility/keywords");

const sample = madeUp("claude-llm-responses-live");

/** llmResponse on the sample, as the runner's real `answer` dependency returns it. */
async function claudeAnswer(prompt: string) {
  const realFetch = globalThis.fetch;
  process.env.DATAFORSEO_USERNAME = "test";
  process.env.DATAFORSEO_PASSWORD = "test";
  globalThis.fetch = (async () => new Response(JSON.stringify(sample), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    const { llmResponse } = await import("../../../dataforseo/llm");
    return await llmResponse("claude", { model: "claude-haiku-4-5", prompt, webSearch: true });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DATAFORSEO_USERNAME;
    delete process.env.DATAFORSEO_PASSWORD;
  }
}

async function until(fn: () => Promise<boolean>, what: string, ms = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("LLM Responses fan-out in AI Visibility", () => {
  it("parseLlmAnswer keeps fan_out_queries in f: deduped, clipped to 150, at most 20", () => {
    const who = whoOf("kelmio.example", "kelmio");
    const long = "q".repeat(400);
    const facts = parseLlmAnswer({ answer: "text", fanOut: ["a", "a", " b ", long, 7, ...Array.from({ length: 30 }, (_, i) => `x${i}`)] }, who);
    assert.equal(facts.f![0], "a");
    assert.equal(facts.f![1], "b");
    assert.equal(facts.f![2].length, 150);
    assert.equal(facts.f!.length, 20);
    assert.equal(parseLlmAnswer({ answer: "text" }, who).f, undefined, "no fan-out, no key: CheckFacts stays small");
  });

  it("a Claude run records the sample's fan-out for each keyword, through the runner", async () => {
    const scope = "llm-fanout-brain";
    const target = "llm-fanout.example";
    const set = await vis.ensureSet({ scope, target, own: true, brand: "llm fanout" });
    await vis.saveKeywords(set.id, [...mergeKeywords(new Map(), [{ keyword: "theme parks france", source: "paste" }, { keyword: "best rollercoasters", source: "paste" }], brandTermsFor(target, "llm fanout")).values()]);
    // Read once, through the real parser: the runner then gets the same answer for every keyword.
    const parsed = await claudeAnswer("theme parks france");
    let clock = 1_000_000;
    runner.setRunnerTestDeps({
      transport: { post: async () => [], ready: async () => [], get: async () => ({ id: "", statusCode: 40400, statusMessage: "", cost: 0, tag: null, result: null }) } as never,
      languages: async () => null,
      sleep: async () => {
        clock += 1000;
        await new Promise((r) => setImmediate(r));
      },
      now: () => clock,
      pollMs: { standard: 1000, priority: 1000 },
      staleMs: { standard: 3_600_000, priority: 3_600_000 },
      lostMs: { standard: 3_600_000, priority: 3_600_000 },
      // The sample is an Opus answer ($0.55): billed at a Haiku price here, or the run's budget guard
      // (rightly) pauses it after the first answer.
      answer: async () => ({ ...parsed, cost: 0.02 }),
    });
    try {
      const fresh = (await vis.getSetById(set.id))!;
      const plan = await runner.planRun(
        { keywords: await vis.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["claude"], queue: "standard", languageCode: "en", models: { claude: "claude-haiku-4-5" } },
        { languages: async () => null },
      );
      const id = await runner.startRun({ set: fresh, plan, platforms: ["claude"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all", models: { claude: "claude-haiku-4-5" } });
      await until(async () => {
        const r = await vis.getRun(id);
        return !!r && r.status === "done" && !runner.getAivisJob(id)?.driving;
      }, "the Claude answers");
      const facts = await vis.factsOfRun(id, "claude");
      assert.equal(facts.length, 2);
      assert.ok(facts.every((f) => f.facts.f?.length === 2), "f kept on every Claude check");
    } finally {
      runner.setRunnerTestDeps(null);
    }
    const hits = await store.listHits(scope);
    assert.deepEqual(
      hits.map((h) => [h.query, h.engine, h.keyword]).sort(),
      [
        ["theme park opening season and parking", "claude", "best rollercoasters"],
        ["theme park opening season and parking", "claude", "theme parks france"],
        ["theme park room price guide", "claude", "best rollercoasters"],
        ["theme park room price guide", "claude", "theme parks france"],
      ],
    );
    assert.ok(hits.every((h) => h.brand === "absent"), "the answer neither cites nor names the brand");
  });
});
