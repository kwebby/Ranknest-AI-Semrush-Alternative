// The store: paid answers are never pushed out by free predicted lists; a
// Brain's fan-out rows stay within their bound, the least recently seen going first, and the page
// can say how many went; the one-time backfill runs in short steps from a saved cursor — exact
// to the microsecond, so a run is never read twice — and two callers never run two steps at once.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db } from "./setup";

const store = await import("../store");
const vis = await import("../../visibility/store");
const { mergeKeywords } = await import("../../visibility/keywords");

const answer = (id: string, engine: "chatgpt" | "google_predicted", n: number) => ({
  id,
  scope: "m6.example",
  keyword: `kw ${n}`,
  engine,
  model: null,
  text: engine === "google_predicted" ? "" : "t",
  fanOut: [],
  citations: [],
  pool: [],
  brand: { cited: false, mentioned: false, position: null },
  predicted: engine === "google_predicted",
  cost: 0,
  createdAt: new Date(Date.UTC(2026, 9, 1) + n * 1000).toISOString(),
});

describe("answers kept per class", () => {
  it("predicted lists past their cap push out older predicted lists only, never a paid answer", async () => {
    for (let i = 0; i < 3; i++) await store.saveFanoutAnswer(answer(`paid-${i}`, "chatgpt", i));
    for (let i = 0; i < store.PREDICTED_KEPT + 5; i++) await store.saveFanoutAnswer(answer(`pred-${i}`, "google_predicted", 10 + i));
    const all = await store.listFanoutAnswers("m6.example");
    assert.equal(all.filter((a) => !a.predicted).length, 3, "every paid answer kept");
    assert.equal(all.filter((a) => a.predicted).length, store.PREDICTED_KEPT);
    assert.ok(!all.some((a) => a.id === "pred-0"), "the oldest predicted list went");
  });
});

describe("the per-Brain bound", () => {
  it("keeps the most recently seen rows, counts what went, and listHits reads them all", async () => {
    const scope = "bound.example";
    for (let i = 0; i < 30; i++) await store.recordHits(scope, [{ query: `q ${i}`, engine: "chatgpt", keyword: "kw", brand: "absent" }], `s${i}`, new Date(Date.UTC(2026, 0, 1 + i)));
    const gone = await store.enforceBound(scope, 20);
    assert.equal(gone, 10);
    const hits = await store.listHits(scope);
    assert.equal(hits.length, 20);
    assert.ok(!hits.some((h) => h.query === "q 0") && hits.some((h) => h.query === "q 29"), "the least recently seen went");
    assert.equal(await store.prunedCount(scope), 10);
    assert.equal(await store.enforceBound(scope, 20), 0, "within the bound: nothing more goes");
    assert.equal(store.ROWS_KEPT, 50_000);
    // Far over the bound: trimmed at most 5,000 rows per call, so no single request waits on a huge delete.
    for (let i = 0; i < 6; i++) await store.recordHits("trim.example", Array.from({ length: 1000 }, (_, j) => ({ query: `t ${i}-${j}`, engine: "gemini" as const, keyword: "k", brand: "absent" as const })), `t${i}`);
    assert.equal(await store.enforceBound("trim.example", 100), 5000);
    assert.equal((await store.listHits("trim.example")).length, 1000);
    assert.equal(await store.enforceBound("trim.example", 100), 900);
  });

  it("the version changes with every write (the table cache's key)", async () => {
    const v1 = await store.hitsVersion("version.example");
    await store.recordHits("version.example", [{ query: "a", engine: "gemini", keyword: "k", brand: "absent" }], "s1");
    const v2 = await store.hitsVersion("version.example");
    await store.recordHits("version.example", [{ query: "a", engine: "gemini", keyword: "k", brand: "absent" }], "s2");
    assert.notEqual(v1, v2);
    assert.notEqual(v2, await store.hitsVersion("version.example"), "a new sighting of the same row changes it too");
  });
});

describe("the backfill in steps", () => {
  async function seed(scope: string, runs: number, keys: number) {
    const set = await vis.ensureSet({ scope, target: scope, own: true, brand: "x" });
    await vis.saveKeywords(set.id, [...mergeKeywords(new Map(), Array.from({ length: keys }, (_, i) => ({ keyword: `kw ${i}`, source: "paste" as const })), []).values()]);
    // Runs created within the same millisecond, microseconds apart: a JS Date would round them together.
    for (let r = 0; r < runs; r++) {
      const id = `${scope}-run-${r}`;
      await db.query(`INSERT INTO aivis_runs (id, set_id, scope, target, status, platforms, created_at) VALUES ($1,$2,$3,$3,'done','["chatgpt"]'::jsonb, '2026-10-01 00:00:00.000100+00'::timestamptz + ($4 || ' microseconds')::interval)`, [id, set.id, scope, String(r)]);
      for (let k = 0; k < keys; k++) {
        const facts = { a: true, c: r === runs - 1, m: false, p: null, y: [], d: [], x: "", f: [`q ${k}`, `shared q`] };
        await db.query("INSERT INTO aivis_checks (run_id, platform, key, status, state, facts, done_at) VALUES ($1,'chatgpt',$2,'done',1,$3::jsonb, now())", [id, `kw ${k}`, JSON.stringify(facts)]);
      }
    }
    return set;
  }

  it("each step is short, picks up where the last stopped, and counts every run once", async () => {
    const scope = "steps.example";
    await seed(scope, 3, 400);
    let st = await store.backfillStatus(scope);
    assert.equal(st.done, false);
    st = await store.backfillStep(scope, 1);
    assert.equal(st.done, false, "one batch per step at a 1 ms budget");
    assert.equal(st.total, 1200);
    assert.equal(st.processed, 150);
    let steps = 1;
    while (!st.done) {
      st = await store.backfillStep(scope, 1);
      steps++;
      assert.ok(steps < 50, "it ends");
    }
    assert.equal(st.processed, 1200);
    const hits = await store.listHits(scope);
    const shared = hits.filter((h) => h.qkey === "shared q");
    assert.equal(shared.length, 400);
    assert.ok(shared.every((h) => h.times === 3), "three runs, each counted once");
    assert.ok(shared.every((h) => h.brand === "cited"), "the newest run's state");
    assert.equal(hits.find((h) => h.qkey === "q 7")!.times, 3);
    const again = await store.backfillStep(scope);
    assert.equal(again.done, true);
  });

  it("two callers at once share one step instead of racing", async () => {
    const scope = "race.example";
    await seed(scope, 1, 200);
    const [a, b] = await Promise.all([store.backfillStep(scope, 1), store.backfillStep(scope, 1)]);
    assert.deepEqual(a, b);
    assert.equal(a.processed, 150);
    await store.backfillAll(scope);
    assert.ok((await store.listHits(scope)).filter((h) => h.qkey === "shared q").every((h) => h.times === 1));
  });
});
