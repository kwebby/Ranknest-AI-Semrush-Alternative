// Problems found once, one test each: the Claude/Perplexity budget guard and cheapest-model choice, one
// active run per set however many starts race, the Labs quote equal to the fetch, "changed only" after a
// Stop, a POST lost in a closed app settled after one sweep, max(post, get) cost, payment and login
// refusals, the Stop race, parsers on junk and hostile payloads, word-boundary brand tagging, stale
// Search Console keywords, the keywords route's sort whitelist and read-only GETs, and split gap prompts.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { madeUp } from "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const service = await import("../service");
const kw = await import("../keywords");
const parse = await import("../parse");
const { parseAiModeFacts } = await import("../platforms");
const { cheapestWebModel } = await import("../models");
const { summarize } = await import("../report");
const { llmAnswerRange } = await import("../../../dataforseo/prices");
const { buildAiVisibilityGapPrompt } = await import("../../../llm-prompt/aiVisibility");

async function makeSet(target: string, n: number, opts: { own?: boolean } = {}) {
  const set = await store.ensureSet({ scope: target, target, own: opts.own ?? true, brand: "kelmio" });
  const rows = kw.mergeKeywords(new Map(), Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 10, position: 1 + (i % 20) })), kw.brandTermsFor(target, "kelmio"));
  await store.saveKeywords(set.id, [...rows.values()]);
  return (await store.getSetById(set.id))!;
}

function useFake(fake: FakeDfs, over: Partial<Parameters<typeof runner.setRunnerTestDeps>[0] & object> = {}) {
  let clock = 1_000_000;
  runner.setRunnerTestDeps({
    transport: fake,
    languages: async () => null,
    sleep: async () => {
      clock += 1000;
      await new Promise((r) => setImmediate(r));
    },
    now: () => clock,
    pollMs: { standard: 1000, priority: 1000 },
    staleMs: { standard: 3.6e6, priority: 3.6e6 },
    lostMs: { standard: 3.6e6, priority: 3.6e6 },
    answer: async () => ({ answer: "", sources: [], cost: 0 }),
    ...over,
  });
}

async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const finished = (id: string) => async () => {
  const r = await store.getRun(id);
  return !!r && ["done", "stopped", "error", "paused"].includes(r.status) && !runner.getAivisJob(id)?.driving;
};
const plan = async (set: { id: string }, platforms: string[], models?: Record<string, string>) =>
  runner.planRun(
    { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: platforms as never, queue: "standard", languageCode: "en", models },
    { languages: async () => null },
  );
const start = (set: Parameters<typeof runner.startRun>[0]["set"], p: Awaited<ReturnType<typeof plan>>, platforms: string[], models?: Record<string, string>) =>
  runner.startRun({ set, plan: p, platforms: platforms as never, queue: "standard", locationName: "United States", languageCode: "en", kind: "all", models });

beforeEach(() => runner.forgetJobsForTest());

describe("Claude / Perplexity spend", () => {
  it("picks the cheapest web-searching model: Haiku over Sonnet/Opus, Sonar over Sonar Pro; undated first", () => {
    const claude = madeUp<{ tasks: { result: { model_name: string; web_search_supported: boolean }[] }[] }>("claude-llm-responses-models").tasks[0].result.map((m) => ({ name: m.model_name, webSearch: m.web_search_supported }));
    assert.equal(cheapestWebModel("claude", claude), "claude-haiku-4-5");
    const pplx = madeUp<{ tasks: { result: { model_name: string; web_search_supported: boolean }[] }[] }>("perplexity-llm-responses-models").tasks[0].result.map((m) => ({ name: m.model_name, webSearch: m.web_search_supported }));
    assert.equal(cheapestWebModel("perplexity", pplx), "sonar");
    assert.equal(cheapestWebModel("claude", [{ name: "claude-opus-5", webSearch: true }, { name: "claude-sonnet-5", webSearch: false }]), "claude-opus-5");
  });

  it("quotes an honest range: the docs' $0.55 Opus answer fits under Opus's high end; an unknown model gets the conservative one", () => {
    const opus = llmAnswerRange("claude", "claude-opus-5");
    const sample = madeUp<{ tasks: { cost: number }[] }>("claude-llm-responses-live").tasks[0].cost;
    assert.ok(sample <= opus.high && sample >= opus.low, `${sample} within ${opus.low}–${opus.high}`);
    assert.deepEqual([llmAnswerRange("claude").tier, llmAnswerRange("perplexity").tier], ["Claude Haiku", "Sonar"]);
    assert.equal(llmAnswerRange("claude", "claude-mystery-9").high, 1);
  });

  it("an answer far dearer than quoted pauses the run at 1.25 × the approved total; Continue asks the new price", async () => {
    const set = await makeSet("budget.example", 30);
    const fake = new FakeDfs(defaultScenario);
    let answers = 0;
    // A stub that bills like the docs' Opus sample, $0.55, for a run approved at Haiku's range.
    useFake(fake, { answer: async () => (answers++, { answer: "About it.", sources: [{ url: "https://rival.com/x" }], cost: 0.55 }) });
    const p = await plan(set, ["claude"], { claude: "claude-haiku-4-5" });
    assert.equal(p.estimate.total, 3, "30 answers × $0.10");
    const id = await start(set, p, ["claude"], { claude: "claude-haiku-4-5" });
    await until(finished(id), "the guard");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "paused");
    assert.match(run.error ?? "", /reached its approved budget/);
    // The first answer goes alone; once it is seen to cost $0.55, that is the worst case — so the run
    // never passes 1.25 × $3.00 = $3.75, and stops within one answer of it.
    assert.ok(run.cost <= 3.75, `spent ${run.cost}`);
    assert.ok(run.cost > 3.75 - 0.55, "it used the budget before stopping");
    const sentBefore = answers;
    const left = await runner.remainingPrice(id);
    assert.equal(left.checks, 30 - sentBefore);
    assert.equal(left.total, Math.round((30 - sentBefore) * 0.55 * 1e6) / 1e6, "Continue is priced at what answers really cost");
    await assert.rejects(runner.continueRun(id, left.total + 1), /price_changed/);
    await runner.continueRun(id, left.total);
    const after = (await store.getRun(id))!;
    assert.equal(after.estimate, Math.round((run.cost + left.total) * 1e6) / 1e6, "the approved total grew by what was approved");
  });
});

describe("one active run per set", () => {
  it("three simultaneous starts on one approval make ONE run; the others are refused run_active", async () => {
    process.env.DATAFORSEO_USERNAME = "t";
    process.env.DATAFORSEO_PASSWORD = "t";
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => {
      if (String(url).endsWith("/appendix/user_data")) return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: 100 } }] }] }), { status: 200 });
      throw new Error("network is off");
    }) as typeof fetch;
    try {
      const fake = new FakeDfs(defaultScenario);
      fake.readyBlocked = true;
      useFake(fake);
      const set = await makeSet("race-start.example", 40);
      const input = { set, platforms: ["ai_mode" as const], queue: "standard" as const, filter: {}, selection: { mode: "all" as const, top: 100 }, kind: "all" as const, market: service.DEFAULT_MARKET, approvedTotal: 0.048 };
      const out = await Promise.allSettled([service.startApprovedRun(input), service.startApprovedRun(input), service.startApprovedRun(input)]);
      assert.equal(out.filter((o) => o.status === "fulfilled").length, 1);
      assert.ok(out.filter((o) => o.status === "rejected").every((o) => (o as PromiseRejectedResult).reason.code === "run_active"));
      assert.equal((await store.listRuns(set.id)).length, 1);
      // The database refuses a second active run even past the service's lock.
      const p = await plan(set, ["ai_mode"]);
      await assert.rejects(start(set, p, ["ai_mode"]), (e: Error) => e instanceof store.RunActiveError);
      // Let the one run finish, so its driver does not spin under the next tests.
      const id = (out.find((o) => o.status === "fulfilled") as PromiseFulfilledResult<{ runId: string }>).value.runId;
      fake.readyBlocked = false;
      await until(finished(id), "the one run");
    } finally {
      globalThis.fetch = real;
      delete process.env.DATAFORSEO_USERNAME;
      delete process.env.DATAFORSEO_PASSWORD;
    }
  });
});

describe("Labs: the quote is the fetch", () => {
  it("a second fetch starts where the first stopped, and duplicate rows do not re-quote", async () => {
    const set = await store.ensureSet({ scope: "labs-m2.example", target: "rival-m2.example", own: false, brand: "rival" });
    await store.updateSet(set.id, { labsTotal: 3200 });
    const calls: { offset: number; limit: number }[] = [];
    const fetchPage = async (pl: Record<string, unknown>) => {
      const offset = Number(pl.offset);
      const limit = Number(pl.limit);
      calls.push({ offset, limit });
      // Every 10th keyword comes twice (organic and AI Overview reference): those merge.
      const items = Array.from({ length: Math.min(limit, 3200 - offset) }, (_, i) => {
        const n = offset + i;
        const k = n % 10 === 9 ? n - 1 : n;
        return { keyword_data: { keyword: `rival kw ${k}`, keyword_info: { search_volume: 9000 - k } }, ranked_serp_element: { serp_item: { type: n % 10 === 9 ? "ai_overview_reference" : "organic", rank_group: 3, url: "https://rival-m2.example/" } } };
      });
      return { totalCount: 3200, items, cost: Math.round((0.012 + items.length * 0.00012) * 1e6) / 1e6 };
    };
    await service.fetchLabsKeywords((await store.getSetById(set.id))!, service.DEFAULT_MARKET, 100, fetchPage as never);
    const s2 = (await store.getSetById(set.id))!;
    assert.equal(s2.labsFetched, 100);
    assert.equal(s2.count, 90, "10 duplicates merged");
    const noLang = { languages: async () => null, balance: 50 };
    // Re-check mode: the quote-is-the-fetch rule as first written (the next-batch mode is in batch.test.ts).
    const base = { set: s2, platforms: ["ai_mode" as const], queue: "standard" as const, filter: {}, kind: "all" as const, market: service.DEFAULT_MARKET, recheck: true };
    const again = await service.estimate({ ...base, selection: { mode: "top", top: 100 } }, noLang);
    assert.equal(again.options.top.labsToFetch, 0, "Top 100 is already fetched: nothing to re-quote");
    const e = await service.estimate({ ...base, selection: { mode: "top", top: 250 } }, noLang);
    assert.equal(e.options.top.labsToFetch, 150);
    calls.length = 0;
    const second = await service.fetchLabsKeywords(s2, service.DEFAULT_MARKET, 100 + e.options.top.labsToFetch, fetchPage as never);
    assert.deepEqual(calls, [{ offset: 100, limit: 150 }]);
    assert.equal(second.cost, e.options.top.estimate.labs!.cost, "what was fetched cost what was quoted");
  });

  it("before the count, 'All' is not priced", async () => {
    const set = await store.ensureSet({ scope: "labs-l3.example", target: "rival-l3.example", own: false, brand: "rival" });
    const e = await service.estimate({ set: (await store.getSetById(set.id))!, platforms: ["ai_mode"], queue: "standard", filter: {}, selection: { mode: "top", top: 100 }, kind: "all", market: service.DEFAULT_MARKET, recheck: true }, { languages: async () => null, balance: 50 });
    assert.equal(e.options.all.needsCount, true);
    assert.equal(e.options.all.label, "All keywords");
  });
});

describe("the queue", () => {
  it("a stopped run marks only answered keywords checked, so 'changed only' offers the rest", async () => {
    const set = await makeSet("m3.example", 300);
    const fake = new FakeDfs(defaultScenario);
    fake.readyBlocked = true;
    const post = fake.post.bind(fake);
    fake.post = async (path, payloads) => {
      await new Promise((r) => setTimeout(r, 60));
      return post(path, payloads);
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["ai_mode"]), ["ai_mode"]);
    await until(async () => (await store.runCounts(id)).posted >= 100, "first POST");
    await runner.stopRun(id);
    fake.readyBlocked = false;
    await until(finished(id), "stopped");
    const done = (await store.runCounts(id)).done;
    const rows = await store.loadKeywords(set.id);
    assert.equal(rows.filter((r) => r.checkedImpressions != null).length, done);
    const changed = await runner.planRun({ keywords: rows, filter: {}, selection: { mode: "all", top: 100 }, kind: "changed", platforms: ["ai_mode"], queue: "standard", languageCode: "en" }, { languages: async () => null });
    assert.equal(changed.keywords.length, 300 - done);
  });

  it("a POST cut off by a closed app is settled by one sweep (unconfirmed), Stop can finish, Continue re-sends it once", async () => {
    const set = await makeSet("m4.example", 150);
    const fake = new FakeDfs(defaultScenario);
    let calls = 0;
    const post = fake.post.bind(fake);
    fake.post = async (path, payloads) => {
      calls++;
      if (calls === 2) return new Promise(() => undefined); // the app closes mid-POST: never answers
      return post(path, payloads);
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["gemini"]), ["gemini"]);
    await until(() => calls >= 2, "the second POST");
    runner.forgetJobsForTest();
    fake.post = post;
    useFake(fake);
    await runner.resumeRuns();
    await until(finished(id), "collect after restart");
    let run = (await store.getRun(id))!;
    const counts = await store.runCounts(id);
    assert.equal(run.status, "paused");
    assert.equal(counts.unconfirmed, 50, "the lost batch is unconfirmed after one sweep, not held 90 minutes");
    assert.equal(run.unconfirmed, 50);
    assert.match(run.error ?? "", /in flight when the app closed/);
    const left = await runner.remainingPrice(id);
    assert.equal(left.checks, 50);
    await runner.continueRun(id, left.total);
    await until(finished(id), "continued");
    run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(fake.tasks.size, 150);
  });

  it("Stop with a lost POST finishes instead of waiting", async () => {
    const set = await makeSet("m4b.example", 150);
    const fake = new FakeDfs(defaultScenario);
    let calls = 0;
    const post = fake.post.bind(fake);
    fake.post = async (path, payloads) => (++calls === 2 ? new Promise(() => undefined) : post(path, payloads));
    useFake(fake);
    const id = await start(set, await plan(set, ["gemini"]), ["gemini"]);
    await until(() => calls >= 2, "the second POST");
    runner.forgetJobsForTest();
    useFake(fake);
    await runner.stopRun(id);
    (runner.getAivisJob(id) as { sweepPosting?: boolean }).sweepPosting = true;
    await until(finished(id), "stopped");
    assert.equal((await store.getRun(id))!.status, "stopped");
  });

  it("a task_get that echoes the task's cost is not added on top of task_post's", async () => {
    const set = await makeSet("m5.example", 20);
    const fake = new FakeDfs(defaultScenario);
    const get = fake.get.bind(fake);
    fake.get = async (path) => {
      const e = await get(path);
      return e.statusCode === 20000 ? { ...e, cost: 0.0012 } : e;
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["chatgpt"]), ["chatgpt"]);
    await until(finished(id), "run");
    assert.equal((await store.getRun(id))!.cost, 0.024, "20 tasks × max($0.0012 post, $0.0012 get)");
  });

  it("per-task 402 → back to pending and paused; Continue after a top-up sends them, none failed", async () => {
    const set = await makeSet("m7.example", 250);
    const fake = new FakeDfs(defaultScenario);
    const post = fake.post.bind(fake);
    let n = 0;
    fake.post = async (path, payloads) => {
      if (++n === 2) return payloads.map((p) => ({ id: "x", statusCode: 40200, statusMessage: "Payment Required.", cost: 0, tag: String(p.tag), result: null }));
      return post(path, payloads);
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["ai_mode"]), ["ai_mode"]);
    await until(finished(id), "pause");
    let run = (await store.getRun(id))!;
    assert.equal(run.status, "paused");
    assert.match(run.error ?? "", /payment required/i);
    assert.equal((await store.runCounts(id)).failed ?? 0, 0);
    fake.post = post;
    await runner.continueRun(id, (await runner.remainingPrice(id)).total);
    await until(finished(id), "continued");
    run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.failed, 0);
    assert.equal(run.error, null);
  });

  it("a whole call refused for payment pauses with a message; a refused login pauses too and still collects what was sent", async () => {
    const set = await makeSet("m7b.example", 30);
    const fake = new FakeDfs(defaultScenario);
    fake.post = async () => {
      throw new Error("dataforseo 40200: Payment Required.");
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["ai_mode"]), ["ai_mode"]);
    await until(finished(id), "pause");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "paused");
    assert.match(run.error ?? "", /payment required/i);

    const set2 = await makeSet("m7c.example", 150);
    const fake2 = new FakeDfs(defaultScenario);
    fake2.delay = 3;
    const post2 = fake2.post.bind(fake2);
    let k = 0;
    fake2.post = async (path, payloads) => {
      if (++k >= 2) throw new Error("dataforseo 401: Unauthorized");
      return post2(path, payloads);
    };
    useFake(fake2);
    const id2 = await start(set2, await plan(set2, ["ai_mode"]), ["ai_mode"]);
    await until(finished(id2), "login refused");
    const run2 = (await store.getRun(id2))!;
    assert.equal(run2.status, "paused");
    assert.match(run2.error ?? "", /refused the login/);
    assert.equal((await store.runCounts(id2)).done, 100, "the first batch, sent before the refusal, was collected");
  });

  it("a Stop between reading a batch and marking it posting wins: that batch is never sent", async () => {
    const set = await makeSet("l1.example", 250);
    const fake = new FakeDfs(defaultScenario);
    fake.readyBlocked = true;
    const post = fake.post.bind(fake);
    fake.post = async (path, payloads) => {
      await new Promise((r) => setTimeout(r, 40));
      return post(path, payloads);
    };
    useFake(fake);
    const id = await start(set, await plan(set, ["ai_mode"]), ["ai_mode"]);
    await until(async () => (await store.runCounts(id)).posted >= 100, "first POST");
    await runner.stopRun(id);
    fake.readyBlocked = false;
    await until(finished(id), "stopped");
    const counts = await store.runCounts(id);
    assert.equal(fake.tasks.size, counts.done, "nothing sent after Stop");
    // markPosting moves only pending rows: a cancelled one is refused, so it can never be posted.
    const cancelled = (await store.skippedAndFailed(id)).find((r) => r.status === "cancelled")!;
    assert.deepEqual(await store.markPosting(id, "ai_mode", [{ key: cancelled.key, tag: "t" }]), []);
  });
});

describe("parsers", () => {
  const who = parse.whoOf("kelmio.example", "kelmio");
  it("null entries anywhere never throw", () => {
    const junk = [{ result: [{ items: [null, 5, { type: "ai_overview", references: [null, { url: "https://kelmio.example/a", domain: "kelmio.example" }], items: [null] }, { type: "organic" }] }] }, { result: [{ sources: [null, 3], items: [null, { sources: [null] }], markdown: "x", fan_out_queries: [null, 5, "q"], brand_entities: [null] }] }];
    for (const j of junk) for (const fn of [parse.parseAiOverview, parse.parseChatGpt, parse.parseGemini, parseAiModeFacts]) assert.doesNotThrow(() => fn(j, who));
    assert.equal(parse.parseAiOverview(junk[0], who).c, true);
    assert.deepEqual(parse.parseChatGpt(junk[1], who).f, ["q"]);
  });
  it("ChatGPT unions item sources; Google's own links are not competitors; domains match on boundaries; FQDN dot and port fold", () => {
    const f = parse.parseChatGpt({ result: [{ markdown: "x", sources: [{ url: "https://a.com/1" }], items: [{ sources: [{ url: "https://www.kelmio.example/b" }] }] }] }, who);
    assert.equal(f.c, true);
    const ao = parse.parseAiOverview({ result: [{ items: [{ type: "ai_overview", markdown: "y", references: [{ url: "https://www.google.com/search?q=x" }, { url: "https://rival.com/" }] }] }] }, who);
    assert.deepEqual(ao.d.map((d) => d.d), ["rival.com"]);
    const m = (text: string, d: string) => parse.factsOf({ answered: true, text, sources: [], who: parse.whoOf(d, d.split(".")[0]) }).m;
    assert.equal(m("the box.com plan", "x.co"), false);
    assert.equal(m("see kelmio.example/blog", "kelmio.example"), true);
    // The domain text alone (no brand word to match): "kelmio.community" is another site.
    const byDomain = (text: string) => parse.factsOf({ answered: true, text, sources: [], who: parse.whoOf("kelmio.example", "") }).m;
    assert.equal(byDomain("kelmio.community"), false);
    assert.equal(byDomain("Visit kelmio.example."), true);
    assert.equal(parse.factsOf({ answered: true, text: "", sources: [{ url: "https://kelmio.example./a" }, { url: "https://kelmio.example:8443/b" }], who }).y.length, 2);
  });
  it("a hostile answer stays small (100 KB URLs, 5,000 sources, huge fan-out)", () => {
    const huge = "https://rival.com/" + "a".repeat(100_000);
    const facts = parse.parseChatGpt({ items: [], sources: Array.from({ length: 5000 }, (_, i) => ({ url: `${huge}${i}`, domain: `d${i}.com` })), markdown: "x".repeat(1_000_000), fan_out_queries: Array.from({ length: 100 }, () => "q".repeat(50_000)) }, who);
    assert.ok(JSON.stringify(facts).length < 20_000);
  });
  it("share folds your apex and subdomain in one answer into one citation", () => {
    const s = summarize({ runId: "r", at: "t", target: "kelmio.example", platforms: ["ai_mode"], keywordCount: 1, facts: [{ platform: "ai_mode", key: "a", facts: { a: true, c: true, m: false, p: 1, y: [], d: [{ d: "kelmio.example", p: 1, u: "" }, { d: "blog.kelmio.example", p: 2, u: "" }, { d: "rival.com", p: 3, u: "" }], x: "" } }], statuses: [] });
    assert.equal(s.overall.share, 0.5);
  });
});

describe("keywords", () => {
  it("brand terms match whole words, not substrings; everyday-word brands need the domain or a user's term", () => {
    const tag = (q: string, d: string, extra: string[] = []) => kw.isBranded(q, kw.brandTermsFor(d, d.split(".")[0], extra));
    for (const [q, d] of [["linear regression explained", "linear.app"], ["square footage calculator", "square.com"], ["application form", "app.com"], ["seat reservation", "sea.com"], ["kelm io", "kelmio.example"]]) assert.equal(tag(q, d), false, q);
    assert.equal(tag("notion.so pricing", "notion.so"), true);
    assert.equal(tag("notion templates", "notion.so", ["notion"]), true, "a user's own term always counts");
    assert.equal(tag("Kelmio.example login", "kelmio.example"), true);
  });
  it("a keyword missing from a refreshed Search Console window is marked stale and ranks after current ones", () => {
    const m = kw.mergeKeywords(new Map(), [{ keyword: "gone", source: "gsc", impressions: 5000, clicks: 1, position: 3 }, { keyword: "here", source: "gsc", impressions: 10, clicks: 0, position: 9 }], []);
    const marked = kw.markGscStale([...m.values()], new Set(["here"]));
    assert.equal(marked.find((r) => r.key === "gone")!.gscStale, true);
    assert.equal(marked.find((r) => r.key === "here")!.gscStale, false);
    assert.deepEqual(kw.selectKeywords(marked, {}, { mode: "top", top: 1 }).map((r) => r.key), ["here"]);
  });
  it("Search Console rows that are null or keyless are skipped", async () => {
    const out = await kw.gscKeywords(async () => [{ keys: [] }, { keys: null }, null, { keys: ["ok"], impressions: "12" }] as never);
    assert.deepEqual(out.inputs.map((i) => [i.keyword, i.impressions]), [["ok", 12]]);
  });
});

describe("the keywords route and the gap list", () => {
  it("the keywords route never treats __proto__ as a column, and a GET creates no set", async () => {
    const route = await import("../../../../app/api/geo/ai-visibility/track/keywords/route");
    const { NextRequest } = await import("next/server");
    const before = (await store.listSets("route-l7.example")).length;
    const res = await route.GET(new NextRequest("http://x/api/geo/ai-visibility/track/keywords?property=sc-domain%3Aroute-l7.example&sort=__proto__"));
    assert.notEqual(res.status, 502);
    assert.equal((await store.listSets("route-l7.example")).length, before, "looking created nothing");
  });
  it("a big gap list comes with parts that each fit a chat", () => {
    const gaps = Array.from({ length: 700 }, (_, i) => ({ key: `k${i}`, keyword: `keyword number ${i} about something`, platform: "ChatGPT", impressions: 1000 - i, position: 4, competitors: Array.from({ length: 4 }, (__, j) => ({ d: `rival${j}.com`, p: j + 1, u: `https://rival${j}.com/${"x".repeat(60)}/${i}` })) }));
    const doc = buildAiVisibilityGapPrompt({ target: "kelmio.example", checkedAt: "2026-10-28T00:00:00Z", platforms: ["ChatGPT"], locationName: "United States", languageCode: "en", keywordsChecked: 700, gaps, bestPages: {} });
    assert.ok(doc.parts && doc.parts.length === 7, `parts: ${doc.parts?.length}`);
    assert.match(doc.parts![1].markdown, /### 101\. /);
  });
});
