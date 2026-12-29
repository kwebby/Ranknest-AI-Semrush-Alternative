// Done keywords, the next batch and the mentions data: keywords already checked are
// highlighted and skipped, the next run does the next 50, and new mentions join the mentions data.
// The queued run end to end against the simulated DataForSEO (./fakeDfs) and a real PGlite: results —
// never sends — mark a keyword checked; the plan, both priced options and the run started on the
// approved card draw the same next batch; a keyword no chosen platform answers never sticks in it; a
// competitor's next batch is fetched from where its Labs list stopped; cited / named results become
// mentions that survive pruneOldChecks and are back-filled from checks saved before this version;
// Discover merges them with the AI mentions database by folded question + platform family.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { db } from "./setup";
import { FakeDfs, defaultScenario, type Scenario } from "./fakeDfs";

const store = await import("../store");
const runner = await import("../runner");
const service = await import("../service");
const findings = await import("../findings");
const batch = await import("../batch");
const { mergeKeywords, brandTermsFor } = await import("../keywords");

type Q = "ai_mode" | "ai_overview" | "chatgpt" | "gemini";

/** A set of n Search Console keywords "kw 0" … "kw n-1", impressions falling, plus pasted extras. */
async function makeSet(scope: string, target: string, n: number, extra: string[] = []) {
  const set = await store.ensureSet({ scope, target, own: true, brand: "kelmio" });
  const rows = mergeKeywords(
    new Map(),
    [...Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 10, position: 3 })), ...extra.map((k) => ({ keyword: k, source: "paste" as const }))],
    brandTermsFor(target, "kelmio"),
  );
  await store.saveKeywords(set.id, [...rows.values()]);
  return (await store.getSetById(set.id))!;
}

function useFake(fake: FakeDfs, languages: (p: string) => Promise<Set<string> | null> = async () => null) {
  let clock = 1_000_000;
  runner.setRunnerTestDeps({
    transport: fake,
    languages: languages as never,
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

const finished = (id: string) => async () => {
  const run = await store.getRun(id);
  return !!run && ["done", "stopped", "error", "paused"].includes(run.status) && !runner.getAivisJob(id)?.driving;
};

async function runToEnd(set: Awaited<ReturnType<typeof makeSet>>, platforms: Q[], opts: { top?: number; mode?: "top" | "all"; skipChecked?: boolean; languages?: (p: string) => Promise<Set<string> | null> } = {}) {
  const keywords = await store.loadKeywords(set.id);
  const plan = await runner.planRun(
    { keywords, filter: {}, selection: { mode: opts.mode ?? "top", top: opts.top ?? 50 }, kind: "all", platforms, queue: "standard", languageCode: "en", skipChecked: opts.skipChecked ?? true },
    { languages: (opts.languages ?? (async () => null)) as never },
  );
  const id = await runner.startRun({ set, plan, platforms, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
  await until(finished(id), "the run to finish");
  return { id, plan };
}

const realFetch = globalThis.fetch;
function withBalance(balance: number) {
  process.env.DATAFORSEO_USERNAME = "test";
  process.env.DATAFORSEO_PASSWORD = "test";
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).endsWith("/appendix/user_data")) return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance } }] }] }), { status: 200 });
    throw new Error(`network is off in tests: ${String(url)}`);
  }) as typeof fetch;
}

beforeEach(() => runner.forgetJobsForTest());
afterEach(() => {
  runner.setRunnerTestDeps(null);
  globalThis.fetch = realFetch;
  delete process.env.DATAFORSEO_USERNAME;
  delete process.env.DATAFORSEO_PASSWORD;
});

const kw = (key: string, checkedOn: Record<string, string> = {}, lang: string | null = null) =>
  ({ key, keyword: key, sources: ["gsc"], branded: false, lang, impressions: 1, clicks: 0, position: 1, checkedImpressions: null, volume: null, rank: null, url: null, aioCited: null, checkedOn }) as never;

describe("the next batch: pure rules", () => {
  it("done = checked on every chosen platform that answers the keyword; a new platform makes it to-do again", () => {
    const at = "2026-10-29T10:00:00.000Z";
    const both = kw("a", { ai_mode: at, chatgpt: at });
    const one = kw("b", { chatgpt: at });
    const none = kw("c");
    assert.equal(batch.isDone(both, ["ai_mode", "chatgpt"]), true);
    assert.equal(batch.needsCheck(one, ["ai_mode", "chatgpt"]), true);
    assert.equal(batch.needsCheck(both, ["ai_mode", "chatgpt", "gemini"]), true, "Gemini was never asked");
    assert.deepEqual(batch.batchProgress([both, one, none], ["ai_mode", "chatgpt"]), { checked: 1, toGo: 2, unanswered: 0 });
    assert.deepEqual(batch.batchPool([both, one, none], ["ai_mode", "chatgpt"], batch.ANSWERS_ALL, {}).map((k: { key: string }) => k.key), ["b", "c"]);
    assert.equal(batch.batchPool([both, one, none], ["ai_mode", "chatgpt"], batch.ANSWERS_ALL, { recheck: true }).length, 3);
    assert.equal(batch.batchPool([both, one, none], ["ai_mode", "chatgpt"], batch.ANSWERS_ALL, { kind: "changed" }).length, 3, "the impressions re-check draws from every keyword");
  });

  it("a platform that cannot answer a keyword's language does not keep it to-do forever", () => {
    const lists = new Map<"ai_mode" | "chatgpt", Set<string> | null>([["ai_mode", new Set(["en"])], ["chatgpt", null]]);
    const answers = batch.answersFrom(lists as never, "en");
    const ja = kw("テスト", { chatgpt: "2026-10-29T10:00:00.000Z" }, "ja");
    assert.equal(answers(ja, "ai_mode"), false);
    assert.equal(batch.isDone(ja, ["ai_mode", "chatgpt"], answers), true);
    const onlyAiMode = kw("テスト2", {}, "ja");
    assert.equal(batch.needsCheck(onlyAiMode, ["ai_mode"], answers), false, "nothing to send");
    assert.deepEqual(batch.batchProgress([onlyAiMode], ["ai_mode"], answers), { checked: 0, toGo: 0, unanswered: 1 });
  });
});

describe("done keywords and the next 50 (queued run)", () => {
  it("50 done → marked from results only, skipped, and the next plan, both prices and the approved run are the next 50", async () => {
    const set = await makeSet("batch-a", "kelmio.example", 120);
    const fake = new FakeDfs(defaultScenario);
    fake.failGet.add("kw 7");
    useFake(fake);
    const first = await runToEnd(set, ["ai_mode", "chatgpt"]);
    assert.deepEqual(first.plan.keywords.map((k) => k.key), Array.from({ length: 50 }, (_, i) => `kw ${i}`));
    const rows = await store.loadKeywords(set.id);
    const checked = rows.filter((r) => Object.keys(r.checkedOn ?? {}).length);
    assert.equal(checked.length, 49, "kw 7's checks failed: not checked");
    const k0 = rows.find((r) => r.key === "kw 0")!;
    assert.deepEqual(Object.keys(k0.checkedOn!).sort(), ["ai_mode", "chatgpt"]);
    assert.ok(k0.checkedAt && Date.parse(k0.checkedAt) > 0);
    assert.equal(rows.find((r) => r.key === "kw 3")!.checkedOn!.ai_mode !== undefined, true, "'no AI answer' is a result too");
    assert.deepEqual(rows.find((r) => r.key === "kw 7")!.checkedOn, {});

    // The next plan: kw 7 (still to do, highest impressions) and kw 50 … kw 98.
    const next = await runner.planRun(
      { keywords: rows, filter: {}, selection: { mode: "top", top: 50 }, kind: "all", platforms: ["ai_mode", "chatgpt"], queue: "standard", languageCode: "en", skipChecked: true },
      { languages: async () => null },
    );
    assert.deepEqual(next.keywords.map((k) => k.key), ["kw 7", ...Array.from({ length: 49 }, (_, i) => `kw ${50 + i}`)]);
    assert.deepEqual(next.progress, { checked: 49, toGo: 71, unanswered: 0 });

    // Both options priced over the same unchecked set; the card's count is what is sent.
    const input = { set: (await store.getSetById(set.id))!, platforms: ["ai_mode", "chatgpt"] as Q[], queue: "standard" as const, filter: {}, selection: { mode: "top" as const, top: 50 }, kind: "all" as const, market: service.DEFAULT_MARKET };
    const est = await service.estimate(input, { languages: async () => null, balance: 50 });
    assert.equal(est.options.top.label, "Next 50 unchecked keywords");
    assert.equal(est.options.top.keywords, 50);
    assert.equal(est.options.top.estimate.total, 0.12, "50 × 2 platforms × $0.0012");
    assert.equal(est.options.all.label, "All 71 unchecked keywords");
    assert.equal(est.options.all.estimate.total, 0.1704);
    assert.equal(est.progress.checked, 49);
    assert.equal(est.progress.toGo, 71);
    assert.equal(est.progress.recheck, false);
    const again = await service.estimate({ ...input, recheck: true }, { languages: async () => null, balance: 50 });
    assert.equal(again.options.top.label, "Top 50 keywords");
    assert.equal(again.options.all.keywords, 120);

    withBalance(50);
    const { runId } = await service.startApprovedRun({ ...input, approvedTotal: est.chosen.estimate.total });
    await until(finished(runId), "the second run");
    const run = (await store.getRun(runId))!;
    assert.equal(run.keywordCount, est.chosen.keywords);
    assert.equal(run.total, est.chosen.estimate.checks);
    const sent = new Set((await store.compactChecks(runId)).map((c) => c.key));
    assert.deepEqual([...sent].sort(), next.keywords.map((k) => k.key).sort());
    // A third look: kw 0 … kw 98 are done (kw 7 failed again), so the next 50 starts at kw 99.
    const third = await service.estimate(input, { languages: async () => null, balance: 50 });
    assert.equal(third.options.top.keywords, 22, "kw 7 and kw 99 … kw 119 are left");
    assert.equal(third.options.all.label, "All 22 unchecked keywords");
  });

  it("a keyword in a script no chosen platform answers in is not drawn into every next batch", async () => {
    const set = await makeSet("batch-lang", "kelmio.example", 4, ["キーワード"]);
    const languages = async (p: string) => (p === "ai_mode" ? new Set(["en"]) : null);
    useFake(new FakeDfs(defaultScenario), languages);
    const first = await runToEnd(set, ["ai_mode", "chatgpt"], { mode: "all", languages });
    assert.equal(first.plan.skipped.length, 1, "AI Mode does not answer in Japanese: skipped, not charged");
    const rows = await store.loadKeywords(set.id);
    assert.deepEqual(Object.keys(rows.find((r) => r.keyword === "キーワード")!.checkedOn!), ["chatgpt"]);
    const next = await runner.planRun(
      { keywords: rows, filter: {}, selection: { mode: "all", top: 50 }, kind: "all", platforms: ["ai_mode", "chatgpt"], queue: "standard", languageCode: "en", skipChecked: true },
      { languages: languages as never },
    );
    assert.equal(next.keywords.length, 0, "every keyword is done on the platforms that answer it");
  });

  it("a competitor's next batch is fetched from where its Labs list stopped, at the price quoted", async () => {
    const labsPage = (calls: { offset: number; limit: number }[]) => async (payload: Record<string, unknown>) => {
      const offset = Number(payload.offset);
      const limit = Number(payload.limit);
      calls.push({ offset, limit });
      const n = Math.max(0, Math.min(limit, 500 - offset));
      return {
        totalCount: 500,
        items: Array.from({ length: n }, (_, i) => ({ keyword_data: { keyword: `kw ${offset + i}`, keyword_info: { search_volume: 9000 - offset - i } }, ranked_serp_element: { serp_item: { type: "organic", rank_group: 4, url: "https://rival.com/" } } })),
        cost: Math.round((0.012 + n * 0.00012) * 1e6) / 1e6,
      };
    };
    const set = await service.setFor("batch-labs", "rival.com", false);
    await store.updateSet(set.id, { labsTotal: 500 });
    await service.fetchLabsKeywords((await store.getSetById(set.id))!, service.DEFAULT_MARKET, 100, labsPage([]) as never);
    useFake(new FakeDfs(defaultScenario));
    await runToEnd((await store.getSetById(set.id))!, ["ai_mode"], { top: 100 });
    const held = (await store.getSetById(set.id))!;
    assert.equal(held.labsFetched, 100);
    const input = { set: held, platforms: ["ai_mode"] as Q[], queue: "standard" as const, filter: {}, selection: { mode: "top" as const, top: 100 }, kind: "all" as const, market: service.DEFAULT_MARKET };
    const est = await service.estimate(input, { languages: async () => null, balance: 50 });
    assert.equal(est.options.top.label, "Next 100 unchecked keywords");
    assert.equal(est.options.top.labsToFetch, 100, "all 100 held are done: the next 100 come from Labs");
    assert.equal(est.options.all.keywords, 400);
    assert.equal(est.options.all.labsToFetch, 400);
    assert.equal(est.progress.notFetched, 400);
    withBalance(50);
    const calls: { offset: number; limit: number }[] = [];
    const { runId } = await service.startApprovedRun({ ...input, approvedTotal: est.chosen.estimate.total }, { fetchPage: labsPage(calls) as never });
    assert.deepEqual(calls, [{ offset: 100, limit: 100 }]);
    await until(finished(runId), "the competitor's second run");
    const keys = new Set((await store.compactChecks(runId)).map((c) => c.key));
    assert.equal(keys.size, 100);
    assert.ok(keys.has("kw 100") && keys.has("kw 199") && !keys.has("kw 0"));
    assert.equal((await store.getRun(runId))!.cost, est.chosen.estimate.total, "100 × $0.0012 + the Labs page $0.024");
  });
});

describe("mentions data", () => {
  it("cited / named answers become mentions (position, cited URL, excerpt, first found / last seen) and go 'gone' when a later check misses", async () => {
    const set = await makeSet("mentions-a", "kelmio.example", 8);
    useFake(new FakeDfs(defaultScenario));
    await runToEnd(set, ["chatgpt"], { mode: "all" });
    let list = await findings.listMentions("mentions-a", "kelmio.example");
    // kw 0 and kw 4 cite kelmio.example; kw 1 and kw 5 name Kelmio; kw 2, 6 cite rivals; kw 3, 7 no answer.
    assert.deepEqual(list.map((m) => m.key).sort(), ["kw 0", "kw 1", "kw 4", "kw 5"]);
    const k0 = list.find((m) => m.key === "kw 0")!;
    assert.equal(k0.cited, true);
    assert.equal(k0.platform, "chatgpt");
    assert.equal(k0.position, 1);
    assert.equal(k0.url, "https://kelmio.example/page-1");
    assert.match(k0.excerpt, /An answer about kw 0/);
    const k1 = list.find((m) => m.key === "kw 1")!;
    assert.equal(k1.cited, false);
    assert.equal(k1.named, true);
    assert.equal(k1.position, null);
    const firstFound = k0.firstFound;

    // A re-check where kw 0 no longer cites or names Kelmio, and kw 4 still does.
    const scenario = (p: "ai_mode" | "ai_overview" | "chatgpt" | "gemini", k: string): Scenario => (k === "kw 0" ? { cite: ["rival.com"], text: "Nothing about it." } : defaultScenario(p, k));
    useFake(new FakeDfs(scenario));
    await runToEnd((await store.getSetById(set.id))!, ["chatgpt"], { mode: "all", skipChecked: false });
    list = await findings.listMentions("mentions-a", "kelmio.example");
    const k0b = list.find((m) => m.key === "kw 0")!;
    assert.ok(k0b.goneAt, "not found by the latest check");
    assert.equal(k0b.lastSeen, k0.lastSeen);
    const k4 = list.find((m) => m.key === "kw 4")!;
    assert.equal(k4.goneAt, null);
    assert.ok(k4.lastSeen > k0.lastSeen);
    assert.equal(k0b.firstFound, firstFound);
    const summary = await findings.mentionSummary("mentions-a", "kelmio.example");
    assert.deepEqual({ total: summary.total, fresh: summary.fresh, database: summary.database }, { total: 3, fresh: 0, database: false }, "no saved database report: nothing is 'new', 3 still found");
  });

  it("back-fills checks saved before this version, counts results only (not sends or failures), and survives pruneOldChecks", async () => {
    const set = await makeSet("backfill-a", "kelmio.example", 6);
    const facts = (c: boolean, m: boolean, p: number | null) => ({ a: true, c, m, p, y: c ? ["https://kelmio.example/x"] : [], d: [], x: "an excerpt" });
    const runs: string[] = [];
    // Four finished runs saved the way 0.6/0.7 saved them: check rows only, nothing read out yet.
    for (let r = 0; r < 4; r++) {
      const id = await store.createRun({ setId: set.id, scope: set.scope, target: set.target, brand: "kelmio", queue: "standard", platforms: ["gemini"], locationName: "United States", languageCode: "en", kind: "all", keywordCount: 3, estimate: 0, models: {}, checks: ["kw 0", "kw 1", "kw 2"].map((key) => ({ platform: "gemini" as const, key, status: "pending" as const })) });
      await store.saveResult(id, "gemini", "kw 0", facts(r === 0, false, r === 0 ? 2 : null) as never, r === 0 ? 3 : 1);
      await store.markPosting(id, "gemini", [{ key: "kw 1", tag: "t" }]);
      await store.markPosted(id, "gemini", [{ key: "kw 1", taskId: `t-${r}`, cost: 0.0012 }]);
      await store.markFailed(id, "gemini", "kw 2", "40501 Invalid Field.");
      await store.setRunStatus(id, r === 3 ? "running" : "done", { finished: r !== 3 });
      runs.push(id);
      await new Promise((res) => setTimeout(res, 5));
    }
    await db.query("UPDATE aivis_runs SET created_at = created_at + ($2 || ' seconds')::interval WHERE id=$1", [runs[3], "10"]);
    const out = await findings.recordFindings(set.id);
    assert.equal(out.runs, 4);
    let rows = await store.loadKeywords(set.id);
    assert.deepEqual(Object.keys(rows.find((r) => r.key === "kw 0")!.checkedOn!), ["gemini"]);
    assert.deepEqual(rows.find((r) => r.key === "kw 1")!.checkedOn, {}, "sent, no result yet");
    assert.deepEqual(rows.find((r) => r.key === "kw 2")!.checkedOn, {}, "failed");
    let list = await findings.listMentions(set.scope, set.target);
    assert.equal(list.length, 1);
    assert.equal(list[0].position, 2);
    assert.ok(list[0].goneAt, "later runs saw kw 0 without Kelmio");

    // The run still going gets its result later: read from where the last pass stopped.
    await store.saveResult(runs[3], "gemini", "kw 1", facts(false, true, null) as never, 2);
    await findings.recordFindings(set.id);
    rows = await store.loadKeywords(set.id);
    assert.deepEqual(Object.keys(rows.find((r) => r.key === "kw 1")!.checkedOn!), ["gemini"]);
    list = await findings.listMentions(set.scope, set.target);
    assert.deepEqual(list.map((m) => m.key).sort(), ["kw 0", "kw 1"]);
    await store.setRunStatus(runs[3], "done", { finished: true });

    // Pruning the oldest run's check rows keeps what they found.
    const before = (await db.query<{ n: string }>("SELECT count(*)::text AS n FROM aivis_checks WHERE run_id=$1", [runs[0]])).rows[0].n;
    assert.equal(before, "3");
    await findings.recordFindings(set.id);
    assert.ok((await store.pruneOldChecks(set.id)) > 0);
    assert.equal((await db.query("SELECT 1 FROM aivis_checks WHERE run_id=$1", [runs[0]])).rows.length, 0);
    rows = await store.loadKeywords(set.id);
    assert.deepEqual(Object.keys(rows.find((r) => r.key === "kw 0")!.checkedOn!), ["gemini"]);
    assert.equal((await findings.listMentions(set.scope, set.target)).length, 2);
    const done = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM aivis_runs WHERE set_id=$1 AND findings_done", [set.id]);
    assert.equal(done.rows[0].n, "4", "every finished run read once");
    assert.equal((await findings.recordFindings(set.id)).runs, 0, "nothing left to read");
  });

  it("removing a competitor removes what its checks found", async () => {
    const set = await service.setFor("mentions-del", "rival-del.example", false);
    await db.query("INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited) VALUES ($1,$2,'k','k','chatgpt',true)", [set.scope, set.target]);
    await service.removeCompetitorSet(set);
    assert.equal((await findings.listMentions(set.scope, set.target)).length, 0);
  });
});

describe("Discover: the mentions table merged with the AI mentions database (SQL, one count everywhere)", () => {
  const seed = async (scope: string, rows: { key: string; platform: string; cited?: boolean; named?: boolean; position?: number | null; url?: string | null; gone?: boolean; seen?: string }[]) => {
    for (const r of rows) {
      await db.query(
        `INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, url, excerpt, first_found, last_seen, gone_at)
         VALUES ($1,'kelmio.example',$2,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10)`,
        [scope, r.key, r.platform, !!r.cited, !!r.named || !r.cited, r.position ?? null, r.url ?? null, `about ${r.key}`, r.seen ?? "2026-10-29T10:00:00Z", r.gone ? "2026-10-29T12:00:00Z" : null],
      );
    }
  };
  const dbRow = (question: string, platform: string, cited = false) => ({ question, platform, model: "gpt", volume: 100, cited, citedUrl: cited ? "https://kelmio.example/db" : "", position: cited ? 4 : null, sources: 5 });

  it("dedupes by folded question + platform family, tags where each row was found and what is new; gone is never new", async () => {
    await seed("disc-a", [
      { key: "best seo tools", platform: "chatgpt", cited: true, position: 2, url: "https://kelmio.example/tools" },
      { key: "seo audit checklist", platform: "ai_mode" },
      { key: "seo audit checklist", platform: "ai_overview", cited: true, position: 3, url: "https://kelmio.example/audit" },
      { key: "kelmio review", platform: "gemini" },
      { key: "old one", platform: "chatgpt", gone: true },
    ]);
    const database = [dbRow("Best  SEO tools", "ChatGPT", true), dbRow("seo audit checklist", "Google AI"), dbRow("what is a crawl budget", "ChatGPT", true)];
    const t = await findings.mentionsTable("disc-a", "kelmio.example", { database, size: 50 });
    assert.equal(t.rows.length, 5);
    const by = new Map(t.rows.map((r) => [r.question.toLowerCase().replace(/\s+/g, " "), r]));
    const tools = by.get("best seo tools")!;
    assert.equal(tools.found, "both");
    assert.equal(tools.position, 2, "the check is fresher: its citation wins");
    assert.equal(tools.citedUrl, "https://kelmio.example/tools");
    assert.equal(tools.volume, 100);
    const audit = by.get("seo audit checklist")!;
    assert.equal(audit.found, "both", "AI Mode and AI Overviews both meet the database's Google AI row");
    assert.deepEqual([...audit.checkPlatforms].sort(), ["ai_mode", "ai_overview"]);
    assert.equal(audit.cited, true);
    const review = by.get("kelmio review")!;
    assert.equal(review.found, "check");
    assert.equal(review.isNew, true);
    assert.equal(review.platform, "Gemini");
    const old = by.get("old one")!;
    assert.equal(old.gone, true);
    assert.equal(old.isNew, false, "never both New and not found by the latest check");
    assert.equal(by.get("what is a crawl budget")!.found, "database");
    // The one count: still-found finds (gone excluded), and those the database lacks.
    assert.deepEqual(
      { total: t.counts.total, fresh: t.counts.fresh, own: t.counts.own, rows: t.counts.rows },
      { total: 3, fresh: 1, own: 4, rows: 5 },
    );
    const google = await findings.mentionsTable("disc-a", "kelmio.example", { database, family: "google" });
    assert.deepEqual(google.rows.map((r) => r.question), ["seo audit checklist"]);
    // Without a saved report nothing is "new"; the Overview's numbers are the same function's.
    const none = await findings.mentionsTable("disc-a", "kelmio.example", { database: null });
    assert.equal(none.counts.fresh, 0);
    assert.ok(none.rows.every((r) => !r.isNew));
    assert.deepEqual(await findings.mentionSummary("disc-a", "kelmio.example"), none.counts);
  });

  it("no 5,000 cap: 6,200 finds count, sort and page in SQL", async () => {
    const n = 6200;
    for (let i = 0; i < n; i += 500) {
      const params: unknown[] = [];
      const vals = Array.from({ length: Math.min(500, n - i) }, (_, j) => {
        const k = i + j;
        params.push(`kw ${String(k).padStart(5, "0")}`, k % 2 === 0, k % 7 === 0 ? 1 : null);
        return `('disc-big','kelmio.example',$${params.length - 2},$${params.length - 2},'chatgpt',$${params.length - 1},NOT $${params.length - 1},$${params.length}::smallint,'',now(),now())`;
      });
      await db.query(`INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, position, excerpt, first_found, last_seen) VALUES ${vals.join(",")}`, params);
    }
    // Grouping and the best row joined back nested-looped with no planner statistics — this page
    // took ~6 s at 6,500 mentions and stalled the app (one connection). One pass now: well under a second.
    const startedAt = performance.now();
    const first = await findings.mentionsTable("disc-big", "kelmio.example", { database: null, sort: "prompt", dir: "asc", page: 1, size: 50 });
    assert.ok(performance.now() - startedAt < 2000, `one page of 6,200 mentions took ${Math.round(performance.now() - startedAt)} ms`);
    assert.equal(first.counts.total, n);
    assert.equal(first.total, n);
    assert.equal(first.pages, Math.ceil(n / 50));
    assert.equal(first.rows[0].question, "kw 00000");
    const last = await findings.mentionsTable("disc-big", "kelmio.example", { database: null, sort: "prompt", dir: "asc", page: first.pages, size: 50 });
    assert.equal(last.rows.at(-1)!.question, `kw ${String(n - 1).padStart(5, "0")}`);
    const byPos = await findings.mentionsTable("disc-big", "kelmio.example", { database: null, sort: "position", dir: "asc", size: 10 });
    assert.ok(byPos.rows.every((r) => r.position === 1), "sorted by position across all 6,200");
    assert.equal((await findings.mentionSummary("disc-big", "kelmio.example")).total, n);
  });
});
