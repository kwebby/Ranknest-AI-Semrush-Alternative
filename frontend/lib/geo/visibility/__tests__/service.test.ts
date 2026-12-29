// The service layer the routes and AI chat share: both options priced side by side for a competitor
// (Labs' total_count is "All N"; each option includes what fetching its keywords costs), the approved
// run re-priced on the server (a changed price is refused), the balance read from user_data (the docs
// sample's negative balance refuses the run before anything is spent), and the Labs list's real cost
// counted in the run's reported cost.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { madeUp } from "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";

const service = await import("../service");
const store = await import("../store");
const runner = await import("../runner");

const labsPage = (calls: Record<string, unknown>[]) => async (payload: Record<string, unknown>) => {
  calls.push(payload);
  const total = 3200;
  const offset = Number(payload.offset);
  const n = Math.max(0, Math.min(Number(payload.limit), total - offset));
  return {
    totalCount: total,
    items: Array.from({ length: n }, (_, i) => ({ keyword_data: { keyword: `rival kw ${offset + i}`, keyword_info: { search_volume: 9000 - offset - i } }, ranked_serp_element: { serp_item: { type: "organic", rank_group: 4, url: "https://rival.example/" } } })),
    cost: Math.round((0.012 + n * 0.00012) * 1e6) / 1e6,
  };
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DATAFORSEO_USERNAME;
  delete process.env.DATAFORSEO_PASSWORD;
});

function withBalance(balance: number | "docs") {
  process.env.DATAFORSEO_USERNAME = "test";
  process.env.DATAFORSEO_PASSWORD = "test";
  const body = balance === "docs" ? madeUp("user-data") : { status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance } }] }] };
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).endsWith("/appendix/user_data")) return new Response(JSON.stringify(body), { status: 200 });
    throw new Error(`network is off in tests: ${String(url)}`);
  }) as typeof fetch;
}

describe("competitor sets: Labs inside each option", () => {
  it("counts first (one paid call), then prices Top 100 and All 3,200 with their keyword lists", async () => {
    const set = await service.setFor("brain-a.example", "rival.example", false);
    const calls: Record<string, unknown>[] = [];
    const counted = await service.countLabsKeywords(set, service.DEFAULT_MARKET, labsPage(calls));
    assert.equal(counted.total, 3200);
    assert.equal(calls[0].limit, 1);
    const fresh = (await store.getSetById(set.id))!;
    assert.equal(fresh.labsTotal, 3200);
    const est = await service.estimate(
      { set: fresh, platforms: ["ai_mode", "ai_overview", "chatgpt", "gemini"], queue: "standard", filter: {}, selection: { mode: "top", top: 100 }, kind: "all", market: service.DEFAULT_MARKET },
      { languages: async () => null, balance: 50 },
    );
    assert.equal(est.options.top.keywords, 100);
    assert.equal(est.options.top.labsToFetch, 100);
    assert.equal(est.options.top.estimate.total, 0.504);
    assert.equal(est.options.all.keywords, 3200);
    assert.equal(est.options.all.estimate.total, 15.792);
    assert.match(est.card.detail, /Keyword list \(DataForSEO Labs\): 1 call × \$0\.012 \+ 100 × \$0\.00012 = \$0\.024/);
  });

  it("the approved run fetches its list, and the run's cost includes what the list cost", async () => {
    withBalance(50);
    const fake = new FakeDfs(defaultScenario);
    runner.setRunnerTestDeps({ transport: fake, languages: async () => null, sleep: async () => new Promise((r) => setImmediate(r)), pollMs: { standard: 1, priority: 1 } });
    const set = (await store.getSet("brain-a.example", "rival.example"))!;
    const base = { set, platforms: ["ai_mode" as const], queue: "standard" as const, filter: {}, selection: { mode: "top" as const, top: 100 }, kind: "all" as const, market: service.DEFAULT_MARKET };
    await assert.rejects(service.startApprovedRun({ ...base, approvedTotal: 0.4 }, { fetchPage: labsPage([]) }), (e: Error & { code?: string }) => e.code === "price_changed");
    const calls: Record<string, unknown>[] = [];
    const { runId } = await service.startApprovedRun({ ...base, approvedTotal: 0.144 }, { fetchPage: labsPage(calls) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].limit, 100);
    const start = Date.now();
    while ((await store.getRun(runId))!.status !== "done" && Date.now() - start < 15_000) await new Promise((r) => setTimeout(r, 5));
    const run = (await store.getRun(runId))!;
    assert.equal(run.status, "done");
    assert.equal(run.keywordCount, 100);
    assert.equal(run.estimate, 0.144, "what the user approved, list included");
    // 100 AI Mode tasks at 0.0012 + the Labs page's 0.024.
    assert.equal(run.cost, 0.144);
    runner.setRunnerTestDeps(null);
  });

  it("a balance that cannot cover the run is refused before anything is spent (the sample's is negative)", async () => {
    withBalance("docs");
    const set = (await store.getSet("brain-a.example", "rival.example"))!;
    const calls: Record<string, unknown>[] = [];
    const runsBefore = (await store.listRuns(set.id)).length;
    await assert.rejects(
      service.startApprovedRun(
        { set, platforms: ["ai_mode"], queue: "standard", filter: {}, selection: { mode: "top", top: 50 }, kind: "all", market: service.DEFAULT_MARKET, approvedTotal: 0.06, recheck: true },
        { fetchPage: labsPage(calls) },
      ),
      (e: Error & { code?: string }) => e.code === "balance_short" && /cannot cover/.test(e.message),
    );
    assert.equal(calls.length, 0, "no Labs call");
    assert.equal((await store.listRuns(set.id)).length, runsBefore, "no run");
    assert.equal(await service.readBalance({ fresh: true }), -3800.5);
  });
});
