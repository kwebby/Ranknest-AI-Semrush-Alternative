// Upgrading an old database, on a REAL PGlite: the app once checked "the top N"
// (no batches) and its pruneOldChecks deleted EVERY row of the runs older than the newest three. The
// first read after the update must not save empty snapshots for those runs (the trend keeps their own
// summaries), must recover "checked" for what they answered (so the next batch does not pay for it
// again), must heal an empty snapshot saved by mistake, and must never block a request for the
// whole back-fill.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { db } from "./setup";

const store = await import("../store");
const runner = await import("../runner");
const service = await import("../service");
const findings = await import("../findings");
const views = await import("../views");
const { mergeKeywords, brandTermsFor } = await import("../keywords");

type P = "ai_mode" | "ai_overview" | "chatgpt" | "gemini";
const ALL4: P[] = ["ai_mode", "ai_overview", "chatgpt", "gemini"];

async function makeSet(scope: string, n: number) {
  const set = await store.ensureSet({ scope, target: "kelmio.example", own: true, brand: "kelmio" });
  const rows = mergeKeywords(
    new Map(),
    Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 100_000 - i, clicks: 10, position: 3 })),
    brandTermsFor("kelmio.example", "kelmio"),
  );
  await store.saveKeywords(set.id, [...rows.values()]);
  return (await store.getSetById(set.id))!;
}

const facts = (i: number) => ({ a: true, c: i % 4 === 0, m: i % 4 === 1, p: i % 4 === 0 ? 1 : null, y: i % 4 === 0 ? [`https://kelmio.example/${i}`] : [], d: [{ d: "rival.com", p: 1, u: "https://rival.com/" }], x: `answer ${i}` });

/** A run as the older version left it: rows saved, keywords marked checked (markChecked), finished with its summary. */
async function legacyRun(setId: string, top: number, platforms: P[], minute: number, from = 0) {
  const set = (await store.getSetById(setId))!;
  const keys = Array.from({ length: top }, (_, i) => `kw ${from + i}`);
  const id = await store.createRun({
    setId,
    scope: set.scope,
    target: set.target,
    brand: "kelmio",
    queue: "standard",
    platforms,
    locationName: "United States",
    languageCode: "en",
    kind: "all",
    keywordCount: top,
    estimate: 0,
    models: {},
    checks: platforms.flatMap((platform) => keys.map((key) => ({ platform, key, status: "pending" as const }))),
  });
  for (const platform of platforms) for (let i = from; i < from + top; i++) await store.saveResult(id, platform, `kw ${i}`, facts(i) as never, i % 4 === 0 ? 3 : i % 4 === 1 ? 2 : 1);
  await db.query("UPDATE aivis_checks SET done_at = $2::timestamptz WHERE run_id=$1", [id, `2026-10-2${minute}T10:00:00Z`]);
  await db.query("UPDATE aivis_runs SET created_at = $2::timestamptz WHERE id=$1", [id, `2026-10-2${minute}T09:59:00Z`]);
  await store.markChecked(setId, keys);
  const run = (await store.getRun(id))!;
  await store.setRunStatus(id, "done", { finished: true, summary: await runner.buildSummary(run) });
  return id;
}

/** The older pruneOldChecks: every row of the finished runs past the newest three. */
async function prune060(setId: string) {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM aivis_runs WHERE set_id=$1 ORDER BY created_at DESC OFFSET 3", [setId]);
  await db.query("DELETE FROM aivis_checks WHERE run_id = ANY($1::text[])", [rows.map((r) => r.id)]);
}

afterEach(() => findings.setSyncWaitForTest(null));

describe("upgrading an old database", () => {
  it("recovers what pruned runs checked, keeps their trend points, and prices nothing already checked", async () => {
    const set = await makeSet("upg-a", 120);
    const r1 = await legacyRun(set.id, 120, ALL4, 1); // every keyword, 4 platforms
    const r2 = await legacyRun(set.id, 60, ALL4, 2);
    const r3 = await legacyRun(set.id, 30, ["ai_mode", "chatgpt"], 3);
    await legacyRun(set.id, 30, ["ai_mode", "chatgpt"], 4);
    await legacyRun(set.id, 30, ["ai_mode", "chatgpt"], 5);
    await prune060(set.id);
    assert.equal((await db.query("SELECT 1 FROM aivis_checks WHERE run_id = ANY($1::text[])", [[r1, r2]])).rows.length, 0, "nothing of runs 1–2 was left");

    await findings.recordFindings(set.id);
    const runs = await store.listRuns(set.id, 10);
    const sum = (id: string) => runs.find((r) => r.id === id)!.summary as unknown as { set?: { keywords: number }; legacy?: boolean };
    assert.equal(sum(r1).set, undefined, "no empty snapshot for a run whose rows are gone");
    assert.equal(sum(r1).legacy, true);
    assert.equal(sum(r3).set?.keywords, 30, "a surviving run still gets its snapshot");

    // Every keyword run 1 answered is checked on its 4 platforms again; real results keep their dates.
    const rows = await store.loadKeywords(set.id);
    assert.ok(rows.every((k) => ALL4.every((p) => k.checkedOn?.[p])), "120 keywords checked on all 4 platforms");
    const k0 = rows.find((k) => k.key === "kw 0")!;
    assert.equal(k0.checkedOn!.chatgpt!.slice(0, 10), "2026-10-25", "a surviving row's date wins");
    assert.equal(k0.checkedOn!.gemini!.slice(0, 10), "2026-10-22", "recovered from the newest pruned run (run 2)");
    const kw100 = rows.find((k) => k.key === "kw 100")!;
    assert.equal(kw100.checkedOn!.gemini!.slice(0, 10), "2026-10-21", "only run 1 reached kw 100");

    const est = await service.estimate(
      { set: (await store.getSetById(set.id))!, platforms: ALL4, queue: "standard", filter: {}, selection: { mode: "top", top: 50 }, kind: "all", market: service.DEFAULT_MARKET },
      { languages: async () => null, balance: 50 },
    );
    assert.equal(est.progress.checked, 120);
    assert.equal(est.progress.toGo, 0);
    assert.equal(est.options.top.keywords, 0, "no paid 'Next 50' for keywords already checked");

    // The trend: the pruned runs keep their own numbers (120, 60), never zeros.
    const trend = await views.trendFor(set.id);
    assert.deepEqual(trend.map((t) => t.keywords), [120, 60, 30, 30, 30]);
    assert.ok(trend.every((t) => t.overallShare > 0));
    // A second pass changes nothing (once per run).
    const again = await findings.recordFindings(set.id);
    assert.equal(again.runs, 0);
  });

  it("a keyword only a pruned run answered is recovered on the platforms every pruned run asked", async () => {
    // Batch-like history (the shape this version's next batches leave): 0–49, 50–99, 100–119 on 4
    // platforms, then three ChatGPT-only re-checks of the top 10 — so the three batches are pruned.
    const set = await makeSet("upg-e", 120);
    await legacyRun(set.id, 50, ALL4, 1, 0);
    await legacyRun(set.id, 50, ALL4, 2, 50);
    await legacyRun(set.id, 20, ALL4, 3, 100);
    for (const m of [4, 5, 6]) await legacyRun(set.id, 10, ["chatgpt"], m);
    await prune060(set.id);
    await findings.recordFindings(set.id);
    const rows = await store.loadKeywords(set.id);
    assert.ok(rows.every((k) => ALL4.every((p) => k.checkedOn?.[p])), "all 120 checked on 4 platforms, not '60 checked · 60 to go'");
    const est = await service.estimate(
      { set: (await store.getSetById(set.id))!, platforms: ALL4, queue: "standard", filter: {}, selection: { mode: "top", top: 50 }, kind: "all", market: service.DEFAULT_MARKET },
      { languages: async () => null, balance: 50 },
    );
    assert.deepEqual([est.progress.checked, est.progress.toGo, est.options.top.keywords], [120, 0, 0]);
  });

  it("heals empty snapshots saved by mistake and recovers then", async () => {
    const set = await makeSet("upg-b", 40);
    const r1 = await legacyRun(set.id, 40, ALL4, 1);
    for (const m of [2, 3, 4]) await legacyRun(set.id, 10, ["chatgpt"], m);
    await prune060(set.id);
    // What an older version could leave: every run read, an empty snapshot on the pruned one, nothing recovered.
    await findings.recordFindings(set.id);
    await db.query(`UPDATE aivis_runs SET summary = (summary - 'legacy') || '{"set":{"keywords":0,"overallShare":0,"cited":0,"byPlatform":{}}}'::jsonb WHERE id=$1`, [r1]);
    await db.query("UPDATE aivis_keywords SET checked_on = '{}'::jsonb, checked_at = NULL WHERE set_id=$1 AND key NOT IN ('kw 0','kw 1','kw 2','kw 3','kw 4','kw 5','kw 6','kw 7','kw 8','kw 9')", [set.id]);
    assert.equal((await views.trendFor(set.id))[0].keywords, 40, "the trend ignores an empty snapshot even before the repair");

    await findings.recordFindings(set.id);
    const run1 = (await store.getRunRow(r1))!;
    assert.equal((run1.summary as unknown as { set?: unknown }).set, undefined, "the empty snapshot is gone");
    const rows = await store.loadKeywords(set.id);
    assert.ok(rows.every((k) => ALL4.every((p) => k.checkedOn?.[p])), "recovered after the repair");
  });

  /** A finished run of n keywords × 4 platforms whose results nobody has read yet (an upgraded user's newest run). */
  async function unread(scope: string, n: number) {
    const set = await makeSet(scope, n);
    const keys = Array.from({ length: n }, (_, i) => `kw ${i}`);
    const id = await store.createRun({
      setId: set.id,
      scope: set.scope,
      target: set.target,
      brand: "kelmio",
      queue: "standard",
      platforms: ALL4,
      locationName: "United States",
      languageCode: "en",
      kind: "all",
      keywordCount: keys.length,
      estimate: 0,
      models: {},
      checks: ALL4.flatMap((platform) => keys.map((key) => ({ platform, key, status: "pending" as const }))),
    });
    await db.query(`UPDATE aivis_checks SET status='done', state=2, done_at=now(), facts='{"a":true,"c":false,"m":true,"p":null,"y":[],"d":[],"x":"answer"}'::jsonb WHERE run_id=$1`, [id]);
    await store.setRunStatus(id, "done", { finished: true, summary: await runner.buildSummary((await store.getRun(id))!) });
    return set;
  }

  it("a page read never waits for the whole back-fill (40,000 results), and the back-fill finishes on its own", async () => {
    const set = await unread("upg-c", 10_000);
    const t0 = Date.now();
    const first = await findings.syncFindings(set.id);
    const waited = Date.now() - t0;
    assert.ok(waited < 1200, `answered in ${waited} ms (the cap is ${findings.SYNC_WAIT_MS} ms)`);
    findings.setSyncWaitForTest(60_000);
    assert.equal((await findings.syncFindings(set.id)).catchingUp, false, `then current (first read: ${first.catchingUp ? "still bringing in" : "done"})`);
    const k = (await store.loadKeywords(set.id)).find((x) => x.key === "kw 9999")!;
    assert.deepEqual(Object.keys(k.checkedOn!).sort(), [...ALL4].sort());
  });

  it("while earlier checks are still coming in, the price says so and starting is refused before anything is spent", async () => {
    const set = await unread("upg-d", 2_000);
    findings.setSyncWaitForTest(1);
    assert.equal((await findings.syncFindings(set.id)).catchingUp, true);
    const input = { set: (await store.getSetById(set.id))!, platforms: ALL4, queue: "standard" as const, filter: {}, selection: { mode: "top" as const, top: 50 }, kind: "all" as const, market: service.DEFAULT_MARKET };
    const est = await service.estimate(input, { languages: async () => null, balance: 50 });
    assert.equal(est.catchingUp, true);
    process.env.DATAFORSEO_USERNAME = "t";
    process.env.DATAFORSEO_PASSWORD = "t";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: 50 } }] }] }))) as typeof fetch;
    try {
      await assert.rejects(service.startApprovedRun({ ...input, approvedTotal: est.chosen.estimate.total }), (e: Error & { code?: string }) => e.code === "catching_up");
      assert.equal((await store.listRuns(set.id)).length, 1, "no run was started");
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.DATAFORSEO_USERNAME;
      delete process.env.DATAFORSEO_PASSWORD;
    }
    findings.setSyncWaitForTest(60_000);
    const after = await service.estimate(input, { languages: async () => null, balance: 50 });
    assert.equal(after.catchingUp, false);
    assert.equal(after.options.top.keywords, 0, "once in: everything is checked");
  });
});
