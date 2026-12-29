// The stored fan-out: each source counted once, the newest answer's brand state kept, a query equal
// to its own keyword left out; the AI Visibility runner's hand-off end to end (a ChatGPT run against
// the simulated DataForSEO queue fills the table), the one-time backfill from checks already stored,
// competitors left out, and rows that outlive pruneOldChecks. Plus the on-demand answers and the
// analyses, each pruned to what is kept.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db } from "./setup";
import { FakeDfs, defaultScenario } from "../../visibility/__tests__/fakeDfs";

const store = await import("../store");
const vis = await import("../../visibility/store");
const runner = await import("../../visibility/runner");
const { mergeKeywords, brandTermsFor } = await import("../../visibility/keywords");

async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("recordHits", () => {
  const scope = "hits.example";
  it("counts a source once, a new source again; the newest answer's brand wins", async () => {
    const t1 = new Date("2026-10-01T00:00:00Z");
    const t2 = new Date("2026-10-02T00:00:00Z");
    await store.recordHits(scope, [{ query: "SEO  Basics", engine: "chatgpt", keyword: "kw a", brand: "absent" }], "run-1", t1);
    await store.recordHits(scope, [{ query: "seo basics", engine: "chatgpt", keyword: "KW A", brand: "absent" }], "run-1", t1);
    let hits = await store.listHits(scope);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].times, 1, "the same task collected twice counts once");
    assert.equal(hits[0].query, "SEO Basics", "the first spelling stays");
    await store.recordHits(scope, [{ query: "seo basics", engine: "chatgpt", keyword: "kw a", brand: "cited" }], "run-2", t2);
    hits = await store.listHits(scope);
    assert.equal(hits[0].times, 2);
    assert.equal(hits[0].brand, "cited");
    // An OLDER source read later (the backfill after the runner) counts, but does not overwrite the newer state.
    await store.recordHits(scope, [{ query: "seo basics", engine: "chatgpt", keyword: "kw a", brand: "absent" }], "run-0", new Date("2026-09-01T00:00:00Z"));
    hits = await store.listHits(scope);
    assert.equal(hits[0].times, 3);
    assert.equal(hits[0].brand, "cited");
    assert.equal(hits[0].firstSeen, "2026-09-01T00:00:00.000Z");
    assert.equal(hits[0].lastSeen, "2026-10-02T00:00:00.000Z");
  });

  it("keeps the last 20 source ids per row, so the list never grows", async () => {
    for (let i = 0; i < 30; i++) await store.recordHits(scope, [{ query: "cap test", engine: "gemini", keyword: "kw b", brand: "absent" }], `s-${i}`);
    const { rows } = await db.query<{ n: number; times: number }>("SELECT cardinality(srcs) AS n, times FROM fanout_queries WHERE scope=$1 AND qkey='cap test'", [scope]);
    assert.equal(Number(rows[0].n), 20);
    assert.equal(Number(rows[0].times), 30);
    // The newest is still recognised.
    await store.recordHits(scope, [{ query: "cap test", engine: "gemini", keyword: "kw b", brand: "absent" }], "s-29");
    assert.equal((await store.listHits(scope)).find((h) => h.qkey === "cap test")!.times, 30);
  });

  it("a query equal to its own keyword, an unknown engine or a blank is not a fan-out", async () => {
    const n = await store.recordHits("blank.example", [
      { query: "Same Thing", engine: "chatgpt", keyword: "same thing", brand: "absent" },
      { query: "x", engine: "bing" as never, keyword: "k", brand: "absent" },
      { query: "  ", engine: "chatgpt", keyword: "k", brand: "absent" },
    ], "s");
    assert.equal(n, 0);
  });
});

describe("the runner's hand-off and the backfill", () => {
  it("a ChatGPT run fills fanout_queries with each answer's brand state; rows outlive pruneOldChecks", async () => {
    // The simulated answers cite / name kelmio.example: the set's target, in a Brain of its own.
    const target = "kelmio.example";
    const scope = "handoff-brain";
    const set = await vis.ensureSet({ scope, target, own: true, brand: "kelmio" });
    const rows = mergeKeywords(new Map(), Array.from({ length: 8 }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 100 - i })), brandTermsFor(target, "kelmio"));
    await vis.saveKeywords(set.id, [...rows.values()]);
    let clock = 1_000_000;
    runner.setRunnerTestDeps({
      transport: new FakeDfs(defaultScenario),
      languages: async () => null,
      sleep: async () => {
        clock += 1000;
        await new Promise((r) => setImmediate(r));
      },
      now: () => clock,
      pollMs: { standard: 1000, priority: 1000 },
      staleMs: { standard: 3_600_000, priority: 3_600_000 },
      lostMs: { standard: 3_600_000, priority: 3_600_000 },
      answer: async () => ({ answer: "", sources: [], cost: 0 }),
    });
    const fresh = (await vis.getSetById(set.id))!;
    const keywords = await vis.loadKeywords(set.id);
    const plan = await runner.planRun({ keywords, filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["chatgpt"], queue: "standard", languageCode: "en" }, { languages: async () => null });
    const id = await runner.startRun({ set: fresh, plan, platforms: ["chatgpt"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(async () => {
      const r = await vis.getRun(id);
      return !!r && r.status === "done" && !runner.getAivisJob(id)?.driving;
    }, "the run to finish");
    runner.setRunnerTestDeps(null);

    const hits = await store.listHits(scope);
    // kw 0 / kw 4 (cited) fan out to "kw n guide" and "seo basics"; kw 1 / kw 5 (named) to "seo basics".
    const seo = hits.filter((h) => h.qkey === "seo basics");
    assert.deepEqual(seo.map((h) => [h.keyword, h.brand]).sort(), [["kw 0", "cited"], ["kw 1", "named"], ["kw 4", "cited"], ["kw 5", "named"]]);
    assert.ok(hits.some((h) => h.qkey === "kw 0 guide" && h.keyword === "kw 0" && h.engine === "chatgpt"));
    assert.equal(hits.length, 6);

    // Prune every check row of the run: the fan-out stays.
    await db.query("DELETE FROM aivis_checks WHERE run_id=$1", [id]);
    assert.equal((await store.listHits(scope)).length, 6);
  });

  it("backfills once from stored checks of the own set only, oldest run first", async () => {
    const scope = "backfill.example";
    const own = await vis.ensureSet({ scope, target: scope, own: true, brand: "backfill" });
    const rival = await vis.ensureSet({ scope, target: "rival.example", own: false, brand: "rival" });
    for (const s of [own, rival]) {
      await vis.saveKeywords(s.id, [...mergeKeywords(new Map(), [{ keyword: "best crm", source: "paste" }], []).values()]);
    }
    const facts = (c: boolean) => ({ a: true, c, m: false, p: c ? 1 : null, y: [], d: [], x: "", f: ["crm pricing", "Best CRM"] });
    const mk = async (setId: string, runId: string, at: string, c: boolean) => {
      await db.query("INSERT INTO aivis_runs (id, set_id, scope, target, status, platforms, created_at) VALUES ($1,$2,$3,$4,'done','[\"chatgpt\"]'::jsonb,$5::timestamptz)", [runId, setId, scope, scope, at]);
      await db.query("INSERT INTO aivis_checks (run_id, platform, key, status, state, facts, done_at) VALUES ($1,'chatgpt','best crm','done',1,$2::jsonb,$3::timestamptz)", [runId, JSON.stringify(facts(c)), at]);
    };
    await mk(own.id, "bf-old", "2026-09-01T00:00:00Z", false);
    await mk(own.id, "bf-new", "2026-10-01T00:00:00Z", true);
    await mk(rival.id, "bf-rival", "2026-10-02T00:00:00Z", false);

    const first = await store.backfillOnce(scope);
    assert.equal(first.ran, true);
    const hits = await store.listHits(scope);
    assert.equal(hits.length, 1, "the keyword's own text is not a fan-out; the rival's set is not read");
    assert.equal(hits[0].query, "crm pricing");
    assert.equal(hits[0].keyword, "best crm");
    assert.equal(hits[0].times, 2);
    assert.equal(hits[0].brand, "cited", "the newest run's state");
    const again = await store.backfillOnce(scope);
    assert.deepEqual(again, { ran: false, rows: 0 });
  });
});

describe("answers and analyses", () => {
  const answer = (id: string, keyword: string, createdAt: string) => ({
    id,
    scope: "answers.example",
    keyword,
    engine: "chatgpt" as const,
    model: "gpt-4o",
    text: "t",
    fanOut: ["q"],
    citations: [],
    pool: [],
    brand: { cited: false, mentioned: false, position: null },
    predicted: false,
    cost: 0.004,
    createdAt,
  });

  it("lists a Brain's answers newest first, one keyword's by its folded text", async () => {
    await store.saveFanoutAnswer(answer("a1", "Best CRM", "2026-10-01T00:00:00.000Z"));
    await store.saveFanoutAnswer(answer("a2", "best  crm", "2026-10-02T00:00:00.000Z"));
    await store.saveFanoutAnswer(answer("a3", "other", "2026-10-03T00:00:00.000Z"));
    assert.deepEqual((await store.listFanoutAnswers("answers.example")).map((x) => x.id), ["a3", "a2", "a1"]);
    assert.deepEqual((await store.listFanoutAnswers("answers.example", "BEST CRM")).map((x) => x.id), ["a2", "a1"]);
    assert.deepEqual(await store.listFanoutAnswers("nobody.example"), []);
  });

  it("keeps the newest few analyses of each kind", async () => {
    for (let i = 0; i < 8; i++) await store.saveAnalysis("an.example", "coverage", { id: `c${i}`, createdAt: `2026-10-0${i + 1}T00:00:00.000Z` });
    await store.saveAnalysis("an.example", "opportunities", { id: "o1", createdAt: "2026-10-01T00:00:00.000Z" });
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM fanout_analyses WHERE scope='an.example' AND kind='coverage'");
    assert.equal(Number(rows[0].n), store.ANALYSES_KEPT);
    assert.equal((await store.latestAnalysis<{ id: string }>("an.example", "coverage"))!.id, "c7");
    assert.equal((await store.latestAnalysis<{ id: string }>("an.example", "opportunities"))!.id, "o1");
  });
});
