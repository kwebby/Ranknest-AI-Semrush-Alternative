// The whole-set report: runs check the next batch of keywords, so the report reads the LATEST
// result of every keyword × platform across the set's runs, pruning never deletes one, and the trend
// plots the set after each run. Eight runs against the simulated DataForSEO (./fakeDfs) and a real
// PGlite: seven batches of 20 keywords and a re-check of the first 20.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { db } from "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const views = await import("../views");
const setview = await import("../setview");
const { mergeKeywords, brandTermsFor } = await import("../keywords");

type Q = "ai_mode" | "ai_overview" | "chatgpt" | "gemini";

async function makeSet(scope: string, target: string, n: number) {
  const set = await store.ensureSet({ scope, target, own: true, brand: "kelmio" });
  const rows = mergeKeywords(
    new Map(),
    Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 10, position: 3 })),
    brandTermsFor(target, "kelmio"),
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

async function runBatch(setId: string, platforms: Q[], opts: { top: number; recheck?: boolean }) {
  const set = (await store.getSetById(setId))!;
  const plan = await runner.planRun(
    { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "top", top: opts.top }, kind: "all", platforms, queue: "standard", languageCode: "en", skipChecked: !opts.recheck },
    { languages: async () => null },
  );
  const id = await runner.startRun({ set, plan, platforms, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
  await until(async () => {
    const run = await store.getRun(id);
    return !!run && ["done", "stopped", "error"].includes(run.status) && !runner.getAivisJob(id)?.driving;
  }, `run ${id}`);
  // Creation times one apart: the order the trend and "newer result" read.
  await new Promise((r) => setTimeout(r, 5));
  return { id, keys: plan.keywords.map((k) => k.key) };
}

const doneRows = async (setId: string, key: string, platform: string) =>
  (
    await db.query<{ run_id: string }>(
      "SELECT c.run_id FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id WHERE r.set_id=$1 AND c.key=$2 AND c.platform=$3 AND c.status='done'",
      [setId, key, platform],
    )
  ).rows;

beforeEach(() => runner.forgetJobsForTest());

describe("the whole set across batch runs", () => {
  it("seven batches + a re-check: every keyword keeps its latest result, the report and trend cover them all", async () => {
    const set = await makeSet("whole-a", "kelmio.example", 140);
    useFake(new FakeDfs(defaultScenario));
    const batches: { id: string; keys: string[] }[] = [];
    for (let i = 0; i < 7; i++) batches.push(await runBatch(set.id, ["ai_mode", "chatgpt"], { top: 20 }));
    assert.deepEqual(batches[0].keys.slice(0, 2), ["kw 0", "kw 1"]);
    assert.deepEqual(batches[6].keys.slice(-1), ["kw 139"]);

    // The run-count rule would have wiped batches 1–4 by now; every checked keyword keeps its result.
    for (let k = 0; k < 140; k++) {
      for (const p of ["ai_mode", "chatgpt"]) assert.equal((await doneRows(set.id, `kw ${k}`, p)).length, 1, `kw ${k} on ${p} keeps its one latest result`);
    }

    // Re-checking the first batch replaces its results: the older rows go, one latest row stays.
    const recheck = await runBatch(set.id, ["ai_mode", "chatgpt"], { top: 20, recheck: true });
    assert.deepEqual(recheck.keys, batches[0].keys);
    const kw0 = await doneRows(set.id, "kw 0", "ai_mode");
    assert.deepEqual(kw0.map((r) => r.run_id), [recheck.id], "batch 1's replaced row is pruned");
    assert.equal((await doneRows(set.id, "kw 20", "ai_mode"))[0]?.run_id, batches[1].id, "batch 2's results are still the latest");
    const total = (await db.query<{ n: string }>("SELECT count(*)::text AS n FROM aivis_checks c JOIN aivis_runs r ON r.id=c.run_id WHERE r.set_id=$1", [set.id])).rows[0].n;
    assert.equal(Number(total), 140 * 2, "bounded: one row per keyword × platform");

    // The whole-set report: every keyword, the summary over all of them, a run still pickable.
    const runs = await store.listRuns(set.id, 200);
    const view = setview.setViewRun(set, runs);
    assert.equal(view.id, `set:${set.id}`);
    assert.deepEqual(view.platforms, ["ai_mode", "chatgpt"]);
    const b = await views.built(view);
    assert.equal(b.rows.length, 140);
    assert.equal(b.summary.overall.keywords, 140);
    assert.equal(b.summary.platforms.find((p) => p.platform === "ai_mode")!.checked, 140);
    assert.deepEqual(b.coverage, { keywords: 140, runs: 7, firstAt: b.coverage!.firstAt, latestAt: b.coverage!.latestAt }, "batch 1 was replaced by the re-check: 7 runs feed the view");
    // defaultScenario: kw n % 4 == 0 cites the site → 35 of 140 keywords.
    assert.equal(b.summary.overall.keywordsCited, 35);
    assert.ok(b.gaps.length > 0 && b.pages.length > 0);
    const one = await views.built((await store.getRun(batches[3].id))!);
    assert.equal(one.rows.length, 20, "one run stays one batch");
    const detail = await setview.latestChecksOfKeyword(set.id, "kw 0");
    assert.deepEqual(detail.map((d) => d.platform).sort(), ["ai_mode", "chatgpt"]);
    assert.ok(detail.every((d) => d.status === "done" && d.at));

    // The trend: the set after each run — 20, 40 … 140 keywords, then 140 again; never a drop to 20.
    const trend = await views.trendFor(set.id);
    assert.deepEqual(trend.map((t) => t.keywords), [20, 40, 60, 80, 100, 120, 140, 140]);
    assert.deepEqual(trend.map((t) => t.byPlatform.ai_mode?.checked), [20, 40, 60, 80, 100, 120, 140, 140]);
    // 5 of every 20 keywords cite the site, so the whole-set rate stays 25% batch after batch.
    for (const t of trend) assert.equal(t.byPlatform.ai_mode!.cited / t.byPlatform.ai_mode!.checked, 0.25);
    runner.setRunnerTestDeps(null);
  });

  it("a run whose rows were pruned keeps its trend point (the snapshot was taken before)", async () => {
    const set = (await store.getSet("whole-a", "kelmio.example"))!;
    const runs = await store.listRuns(set.id, 200);
    const first = runs[runs.length - 1];
    assert.equal((await db.query("SELECT 1 FROM aivis_checks WHERE run_id=$1", [first.id])).rows.length, 0, "batch 1's rows are gone");
    const snap = (first.summary as unknown as { set?: { keywords: number } }).set;
    assert.equal(snap?.keywords, 20);
  });
});
