// Batches and re-sends, against the simulated DataForSEO (./fakeDfs) and a real PGlite:
// the next batch asks a keyword only on the platforms without its result, and the
// card counts exactly those checks; a platform that failed is re-sent alone; checks go out in the
// plan's Top order, so a Stop leaves the lowest-priority keywords unsent; a run whose results were
// all replaced reads as empty to the run picker.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { db } from "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const service = await import("../service");
const setview = await import("../setview");
const { mergeKeywords, brandTermsFor } = await import("../keywords");

type Q = "ai_mode" | "ai_overview" | "chatgpt" | "gemini";
const ALL4: Q[] = ["ai_mode", "ai_overview", "chatgpt", "gemini"];

async function makeSet(scope: string, n: number) {
  const set = await store.ensureSet({ scope, target: "kelmio.example", own: true, brand: "kelmio" });
  // Added in a scrambled order: the Top order must come from impressions, not from insertion or key.
  const order = Array.from({ length: n }, (_, i) => (i * 7) % n);
  const rows = mergeKeywords(
    new Map(),
    order.map((i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 100_000 - i * 10, clicks: 10, position: 3 })),
    brandTermsFor("kelmio.example", "kelmio"),
  );
  await store.saveKeywords(set.id, [...rows.values()]);
  return (await store.getSetById(set.id))!;
}

function useFake(fake: FakeDfs) {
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
  });
}

async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function run(setId: string, platforms: Q[], top: number) {
  const set = (await store.getSetById(setId))!;
  const plan = await runner.planRun(
    { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "top", top }, kind: "all", platforms, queue: "standard", languageCode: "en", skipChecked: true },
    { languages: async () => null },
  );
  const id = await runner.startRun({ set, plan, platforms, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
  await until(async () => {
    const r = await store.getRun(id);
    return !!r && ["done", "stopped", "error"].includes(r.status) && !runner.getAivisJob(id)?.driving;
  }, "run");
  await new Promise((r) => setTimeout(r, 5));
  return { id, plan };
}

beforeEach(() => runner.forgetJobsForTest());

describe("the next batch asks only where there is no result yet", () => {
  it("3 of 4 platforms done → 1 check; a failed platform is re-sent alone; the card counts exactly what is sent", async () => {
    const set = await makeSet("fx-a", 20);
    const fake = new FakeDfs(defaultScenario);
    useFake(fake);
    await run(set.id, ["ai_overview", "chatgpt", "gemini"], 10);
    // kw 3's AI Mode answer fails this time: only that check is still to do for it.
    fake.failGet.add("kw 3");
    await run(set.id, ["ai_mode"], 5);
    fake.failGet.clear();
    const keys = (await store.loadKeywords(set.id)).filter((k) => k.key === "kw 0" || k.key === "kw 3");
    assert.deepEqual(Object.keys(keys.find((k) => k.key === "kw 0")!.checkedOn!).sort(), [...ALL4].sort());
    assert.deepEqual(Object.keys(keys.find((k) => k.key === "kw 3")!.checkedOn!).sort(), ["ai_overview", "chatgpt", "gemini"], "AI Mode failed for kw 3");

    const input = { set: (await store.getSetById(set.id))!, platforms: ALL4, queue: "standard" as const, filter: {}, selection: { mode: "top" as const, top: 10 }, kind: "all" as const, market: service.DEFAULT_MARKET };
    const est = await service.estimate(input, { languages: async () => null, balance: 50 });
    // Next 10: kw 3 (AI Mode only), kw 5–9 (AI Mode only), kw 10–13 (all four).
    assert.equal(est.options.top.keywords, 10);
    assert.equal(est.options.top.estimate.checks, 1 + 5 + 4 * 4);
    const line = (p: Q) => est.options.top.estimate.lines.find((l) => l.platform === p)!;
    assert.equal(line("ai_mode").checks, 10);
    assert.equal(line("gemini").checks, 4);
    assert.equal(line("gemini").already, 6);
    assert.match(est.card.title, /^Check 10 keywords \(22 checks\) for kelmio\.example on 4 AI platforms/);
    assert.match(est.card.detail, /Gemini: 4 × \$0\.0012 = \$0\.0048 \(6 already checked there, not sent\)/);

    const before = new Set(fake.tasks.keys());
    const plan = await runner.planRun(
      { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "top", top: 10 }, kind: "all", platforms: ALL4, queue: "standard", languageCode: "en", skipChecked: true },
      { languages: async () => null },
    );
    assert.equal(plan.checks.length, est.options.top.estimate.checks, "the plan sends what the card counts");
    const id = await runner.startRun({ set, plan, platforms: ALL4, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(async () => (await store.getRun(id))!.status === "done", "the next batch");
    const sent = [...fake.tasks.values()].filter((t) => !before.has(t.id));
    assert.equal(sent.length, 22);
    assert.deepEqual(sent.filter((t) => t.keyword === "kw 3").map((t) => t.platform), ["ai_mode"], "kw 3 re-sent to the platform that failed only");
    assert.ok(!sent.some((t) => t.keyword === "kw 7" && t.platform !== "ai_mode"));
    runner.setRunnerTestDeps(null);
  });
});

describe("sending order and the run picker", () => {
  it("checks go out in the Top order (impressions), so a Stop leaves the lowest-priority keywords unsent", async () => {
    const set = await makeSet("fx-b", 150);
    const plan = await runner.planRun(
      { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 0 }, kind: "all", platforms: ["chatgpt"], queue: "standard", languageCode: "en" },
      { languages: async () => null },
    );
    const id = await store.createRun({ setId: set.id, scope: set.scope, target: set.target, brand: "kelmio", queue: "standard", platforms: ["chatgpt"], locationName: "United States", languageCode: "en", kind: "all", keywordCount: 150, estimate: 0, models: {}, checks: plan.checks });
    const first = await store.pendingChecks(id, "chatgpt", 100);
    assert.deepEqual(first.map((c) => c.key), Array.from({ length: 100 }, (_, i) => `kw ${i}`), "the top 100 by impressions, in order");
  });

  it("a run whose results were all replaced by later checks reads as empty (0 results) for the picker", async () => {
    const set = await makeSet("fx-c", 10);
    useFake(new FakeDfs(defaultScenario));
    const a = await run(set.id, ["chatgpt"], 10);
    const b = await run(set.id, ["gemini"], 10);
    // Re-check chatgpt four times: run a's rows are replaced, then pruned once it is past the newest three.
    for (let i = 0; i < 4; i++) {
      const s2 = (await store.getSetById(set.id))!;
      const plan = await runner.planRun({ keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "top", top: 10 }, kind: "all", platforms: ["chatgpt"], queue: "standard", languageCode: "en" }, { languages: async () => null });
      const id = await runner.startRun({ set: s2, plan, platforms: ["chatgpt"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
      await until(async () => (await store.getRun(id))!.status === "done" && !runner.getAivisJob(id)?.driving, "re-check");
      await new Promise((r) => setTimeout(r, 5));
    }
    const results = await setview.resultsPerRun([a.id, b.id]);
    assert.equal(results.get(a.id) ?? 0, 0, "every result of run a was replaced");
    assert.equal(results.get(b.id), 10, "run b still holds the only Gemini results");
    assert.equal((await db.query("SELECT 1 FROM aivis_checks WHERE run_id=$1", [b.id])).rows.length, 10);
    runner.setRunnerTestDeps(null);
  });
});

describe("a typed domain has real labels", () => {
  it("refuses a..b.com and -bad-.com, keeps real ones", async () => {
    const { cleanTarget } = await import("../service");
    for (const bad of ["a..b.com", "-bad-.com", "bad-.com", ".com", "a.-b.com", "javascript:alert(1)", "localhost"]) assert.equal(cleanTarget(bad), "", bad);
    for (const good of ["kelmio.example", "www.Rival.co.uk/x", "sub.do-main.io", "xn--80ak6aa92e.com"]) assert.ok(cleanTarget(good), good);
  });
});

