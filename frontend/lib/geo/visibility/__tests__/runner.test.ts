// The queued run end to end against a simulated DataForSEO (./fakeDfs) and a real PGlite: 100 tasks
// per task_post, collection through tasks_ready and task_get, per-task failures that fail one check
// only, a restart in the middle (collecting resumes by itself, sending waits for Continue), a POST
// whose answer was lost (found again by its tag, never paid twice), Stop, and the run's summary.
import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const { mergeKeywords, brandTermsFor } = await import("../keywords");

const ALL4 = ["ai_mode", "ai_overview", "chatgpt", "gemini"] as const;

/** A test's own set: n Search Console keywords "kw 0" … "kw n-1", impressions falling. */
async function makeSet(target: string, n: number, extra: string[] = []) {
  const set = await store.ensureSet({ scope: target, target, own: true, brand: "kelmio" });
  const rows = mergeKeywords(
    new Map(),
    [...Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 10, position: 1 + (i % 20) })), ...extra.map((k) => ({ keyword: k, source: "paste" as const }))],
    brandTermsFor(target, "kelmio"),
  );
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
    staleMs: { standard: 60 * 60_000, priority: 60 * 60_000 },
    lostMs: { standard: 60 * 60_000, priority: 60 * 60_000 },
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
  const run = await store.getRun(id);
  return !!run && ["done", "stopped", "error", "paused"].includes(run.status) && !runner.getAivisJob(id)?.driving;
};

async function plan(set: Awaited<ReturnType<typeof makeSet>>, opts: { platforms?: string[]; top?: number; mode?: "top" | "all" } = {}) {
  const keywords = await store.loadKeywords(set.id);
  const platforms = (opts.platforms ?? [...ALL4]) as ("ai_mode" | "ai_overview" | "chatgpt" | "gemini")[];
  return runner.planRun(
    { keywords, filter: {}, selection: { mode: opts.mode ?? "all", top: opts.top ?? 100 }, kind: "all", platforms, queue: "standard", languageCode: "en" },
    { languages: async () => null },
  );
}

beforeEach(() => runner.forgetJobsForTest());

describe("a queued run", () => {
  it("sends 100 tasks per task_post, collects every answer and summarises them", async () => {
    const set = await makeSet("kelmio.example", 250);
    const fake = new FakeDfs(defaultScenario);
    useFake(fake);
    const p = await plan(set);
    assert.equal(p.keywords.length, 250);
    assert.equal(p.estimate.checks, 1000);
    const id = await runner.startRun({ set, plan: p, platforms: [...ALL4], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(finished(id), "the run to finish");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.total, 1000);
    assert.equal(run.done, 1000);
    assert.equal(run.failed, 0);
    // 250 keywords × 4 platforms in posts of at most 100: 3 per platform.
    assert.equal(fake.posts.length, 12);
    assert.ok(fake.posts.every((x) => x.count <= 100));
    // Real cost = what task_post reported (0.0012 each; task_get reported 0).
    assert.equal(run.cost, 1.2);
    const row = (await store.getRunRow(id))!;
    const s = row.summary!;
    assert.ok(s, "summary saved");
    for (const ps of s.platforms) {
      // kw n: n%4==0 cited, 1 mentioned, 2 absent, 3 no answer → 63 / 63 / 62 / 62 of 250.
      assert.equal(ps.checked, 250, ps.platform);
      assert.equal(ps.cited, 63, ps.platform);
      assert.equal(ps.mentioned, 63, ps.platform);
      assert.equal(ps.absent, 62, ps.platform);
      assert.equal(ps.noAnswer, 62, ps.platform);
    }
    assert.equal(s.overall.keywordsCited, 63);
    assert.ok(s.topDomains[0].domain === "rival.com");
    assert.ok(s.topDomains.some((d) => d.isYou && d.domain === "kelmio.example"));
  });

  it("a per-task failure fails that check only; a failed task_get does too", async () => {
    const set = await makeSet("partial.example", 20, ["bad post", "bad get"]);
    const fake = new FakeDfs(defaultScenario);
    fake.rejectPost.add("bad post");
    fake.failGet.add("bad get");
    useFake(fake);
    const p = await plan(set, { platforms: ["ai_mode", "chatgpt"] });
    const id = await runner.startRun({ set, plan: p, platforms: ["ai_mode", "chatgpt"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(finished(id), "the run to finish");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.total, 44);
    assert.equal(run.failed, 4, "bad post and bad get on both platforms");
    assert.equal(run.done, 44);
    const listed = await store.skippedAndFailed(id);
    assert.ok(listed.some((r) => r.key === "bad post" && /40501/.test(r.error ?? "")));
    // The rejected tasks were never charged: 42 created tasks × 0.0012.
    assert.equal(run.cost, Math.round(42 * 0.0012 * 1e6) / 1e6);
  });

  it("resumes collecting after a restart; checks not sent yet wait for Continue", async () => {
    const set = await makeSet("restart.example", 150);
    const fake = new FakeDfs(defaultScenario);
    fake.readyBlocked = true;
    // Generation 1: posts the first platform's 150 checks, then the "process dies" (its sleep never returns).
    let frozen = false;
    useFake(fake, {
      sleep: () => (frozen ? new Promise(() => undefined) : new Promise((r) => setImmediate(r))),
    });
    const p = await plan(set, { platforms: ["ai_mode", "gemini"] });
    // Hold the second platform's POSTs back by failing them until the "crash".
    const realPost = fake.post.bind(fake);
    fake.post = async (path, payloads) => {
      if (path.includes("/gemini/")) {
        frozen = true;
        throw new Error("dataforseo 500: upstream");
      }
      return realPost(path, payloads);
    };
    const id = await runner.startRun({ set, plan: p, platforms: ["ai_mode", "gemini"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(async () => (await store.runCounts(id)).posted === 150 && frozen, "AI Mode posted and the crash");
    // The restart: memory is gone, the table is not.
    runner.forgetJobsForTest();
    fake.post = realPost;
    fake.readyBlocked = false;
    useFake(fake);
    const resumed = await runner.resumeRuns();
    assert.ok(resumed.includes(id));
    await until(finished(id), "collection after the restart");
    let run = (await store.getRun(id))!;
    assert.equal(run.status, "paused", "Gemini was never sent: it waits for the user");
    assert.equal((await store.runCounts(id)).done, 150, "every AI Mode answer was collected after the restart");
    assert.equal(fake.posts.filter((x) => x.path.includes("/gemini/")).length, 0, "nothing paid was sent unattended");
    await runner.continueRun(id);
    await until(finished(id), "the continued run");
    run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.done, 300);
  });

  it("a POST whose answer was lost is found again by its tag, never sent twice", async () => {
    const set = await makeSet("dropped.example", 30);
    const fake = new FakeDfs(defaultScenario);
    fake.dropPostAt = 0;
    useFake(fake);
    const p = await plan(set, { platforms: ["chatgpt"] });
    const id = await runner.startRun({ set, plan: p, platforms: ["chatgpt"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(finished(id), "the run to finish");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.done, 30);
    assert.equal(fake.posts.length, 1, "the dropped POST was not repeated");
    assert.equal(fake.tasks.size, 30, "30 tasks set, not 60");
  });

  it("Stop cancels what was not sent and still collects what was paid for", async () => {
    const set = await makeSet("stop.example", 300);
    const fake = new FakeDfs(defaultScenario);
    fake.readyBlocked = true;
    useFake(fake);
    const p = await plan(set, { platforms: ["ai_mode"] });
    const id = await runner.startRun({ set, plan: p, platforms: ["ai_mode"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(async () => (await store.runCounts(id)).posted >= 100, "the first POST");
    await runner.stopRun(id);
    fake.readyBlocked = false;
    await until(finished(id), "the stopped run");
    const run = (await store.getRun(id))!;
    const counts = await store.runCounts(id);
    assert.equal(run.status, "stopped");
    assert.ok(counts.done >= 100, "the posted checks were collected");
    assert.equal(counts.done + (counts.cancelled ?? 0), 300);
    assert.equal(fake.tasks.size, counts.done, "nothing was sent after Stop");
    assert.ok((await store.getRunRow(id))!.summary, "a stopped run is summarised too");
  });

  it("Claude / Perplexity: one LLM Responses answer per keyword, billed what DataForSEO reports; an unclear failure fails the check without asking again", async () => {
    const set = await makeSet("answers.example", 6, ["always fails"]);
    const fake = new FakeDfs(defaultScenario);
    const asked: string[] = [];
    useFake(fake, {
      answer: async (provider, opts) => {
        asked.push(`${provider}:${opts.model}:${opts.prompt}`);
        if (opts.prompt === "always fails") throw new Error("dataforseo 500: model unavailable");
        const n = Number(/(\d+)/.exec(opts.prompt)?.[1] ?? 0);
        return { answer: `About ${opts.prompt}.`, sources: n % 2 ? [{ url: "https://rival.com/x" }] : [{ url: "https://rival.com/x" }, { url: "https://www.answers.example/guide?utm_source=x" }], cost: 0.0118 };
      },
    });
    const p = await runner.planRun(
      { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["claude"], queue: "standard", languageCode: "en", models: { claude: "claude-haiku-4-5" } },
      { languages: async () => null },
    );
    assert.equal(p.estimate.estimated, true, "priced as an estimate per answer");
    assert.equal(p.estimate.total, 0.7, "7 answers at Haiku's high end, $0.10");
    const id = await runner.startRun({ set, plan: p, platforms: ["claude"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all", models: { claude: "claude-haiku-4-5" } });
    await until(finished(id), "the answers");
    const run = (await store.getRun(id))!;
    assert.equal(run.status, "done");
    assert.equal(run.done, 7);
    assert.equal(run.failed, 1);
    assert.equal(fake.posts.length, 0, "nothing queued: answers are asked one at a time");
    assert.ok(asked.every((a) => a.startsWith("claude:claude-haiku-4-5:")));
    // Once, not three times: a 500 can come after the model has answered and been billed, so asking again could pay twice.
    assert.equal(asked.filter((a) => a.endsWith("always fails")).length, 1);
    assert.equal(run.cost, Math.round(6 * 0.0118 * 1e6) / 1e6, "the cost DataForSEO reported per answer");
    const s = (await store.getRunRow(id))!.summary!;
    assert.equal(s.platforms[0].cited, 3);
  });

  it("the plan skips (and does not charge) keywords a platform cannot answer", async () => {
    const set = await makeSet("lang.example", 5, ["東京 ラーメン", "лучшие инструменты"]);
    const keywords = await store.loadKeywords(set.id);
    const p = await runner.planRun(
      { keywords, filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["ai_mode", "ai_overview"], queue: "standard", languageCode: "en" },
      { languages: async (platform) => (platform === "ai_mode" ? new Set(["en", "ja", "de"]) : null) },
    );
    assert.equal(p.keywords.length, 7);
    assert.deepEqual(p.skipped.map((s) => [s.keyword, s.platform]), [["лучшие инструменты", "ai_mode"]]);
    assert.equal(p.estimate.lines.find((l) => l.platform === "ai_mode")!.checks, 6);
    assert.equal(p.estimate.lines.find((l) => l.platform === "ai_overview")!.checks, 7);
    // A market language the platform does not answer in skips the whole platform.
    const de = await runner.planRun(
      { keywords, filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["ai_mode"], queue: "standard", languageCode: "sw" },
      { languages: async () => new Set(["en"]) },
    );
    assert.equal(de.estimate.checks, 0);
    assert.deepEqual(de.unsupported, [{ platform: "ai_mode", language: "sw" }]);
  });

  it("top N picks the highest-impression keywords; 'changed' only those whose impressions moved", async () => {
    const set = await makeSet("top.example", 40);
    const keywords = await store.loadKeywords(set.id);
    const top = await runner.planRun(
      { keywords, filter: {}, selection: { mode: "top", top: 10 }, kind: "all", platforms: ["ai_mode"], queue: "standard", languageCode: "en" },
      { languages: async () => null },
    );
    assert.deepEqual(top.keywords.map((k) => k.keyword), Array.from({ length: 10 }, (_, i) => `kw ${i}`));
    // Mark them checked, then move one keyword's impressions a lot.
    await store.markChecked(set.id, keywords.map((k) => k.key));
    const reloaded = await store.loadKeywords(set.id);
    const moved = reloaded.map((k) => (k.key === "kw 3" ? { ...k, impressions: 50 } : k));
    await store.saveKeywords(set.id, moved);
    const changed = await runner.planRun(
      { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "changed", platforms: ["ai_mode"], queue: "standard", languageCode: "en" },
      { languages: async () => null },
    );
    assert.deepEqual(changed.keywords.map((k) => k.keyword), ["kw 3"]);
  });
});
