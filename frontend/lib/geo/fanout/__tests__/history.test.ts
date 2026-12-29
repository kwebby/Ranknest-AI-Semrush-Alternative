// A keyword's own page and the History tab: which answers make one run (a runId, or for older answers
// the keyword within a minute), what changed per engine with predicted kept apart, free-first reads that
// call nothing, the retention limit, and that all of it stays fast at 1,000 runs. The AI model and
// DataForSEO are stubs; the database is a real PGlite. The long ChatGPT search and Perplexity's missing
// fan-out below are shaped like real responses.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { db } from "./setup";

const h = await import("../history");
const runs = await import("../runs");
const store = await import("../store");
const svc = await import("../service");
const vis = await import("../../visibility/store");
const { keywordKey } = await import("../../visibility/keywords");
const { mergeKeywords } = await import("../../visibility/keywords");

const REAL_LONG = "best SEO tools for small businesses 2026 comparison pricing features Rankwell Linkora Serpio NX Cairn Keyfinch Google Search Console";
const MARKET = { locationName: "United States", languageCode: "en" };
afterEach(() => svc.setFanoutTestDeps(null));

const summary = (o: Partial<import("../history").AnswerSummary> & { id: string; engine: import("../types").FanoutEngine; createdAt: string }): import("../history").AnswerSummary => ({
  runId: null,
  keyword: "best crm",
  kwKey: "best crm",
  fanOut: [],
  searches: o.fanOut?.length ?? 0,
  brand: { cited: false, mentioned: false, position: null },
  answered: o.engine !== "google_predicted",
  cost: 0,
  predicted: o.engine === "google_predicted",
  market: null,
  model: null,
  ...o,
});

describe("which answers make one run", () => {
  it("a runId groups the engines of one request, however far apart they finished", () => {
    const out = h.groupRuns([
      summary({ id: "a", runId: "r1", engine: "chatgpt", createdAt: "2026-10-30T10:00:00.000Z", fanOut: ["q1"], cost: 0.004 }),
      summary({ id: "b", runId: "r1", engine: "gemini", createdAt: "2026-10-30T10:02:30.000Z", fanOut: ["q2", "q3"], cost: 0.03, brand: { cited: true, mentioned: true, position: 2 } }),
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].id, "r1");
    assert.deepEqual(out[0].engines.map((e) => e.engine), ["chatgpt", "gemini"]);
    assert.equal(out[0].searches, 3);
    assert.equal(out[0].cost, 0.034);
    assert.equal(out[0].brand, "cited");
    assert.equal(out[0].at, "2026-10-30T10:00:00.000Z");
    assert.equal(out[0].old, false);
  });

  it("older answers with no runId group by keyword within the same minute", () => {
    const out = h.groupRuns([
      summary({ id: "a", engine: "chatgpt", createdAt: "2026-09-01T10:00:05.000Z" }),
      summary({ id: "b", engine: "gemini", createdAt: "2026-09-01T10:00:50.000Z" }),
      summary({ id: "c", engine: "chatgpt", createdAt: "2026-09-01T10:01:10.000Z" }),
      summary({ id: "d", engine: "chatgpt", keyword: "other", kwKey: "other", createdAt: "2026-09-01T10:00:10.000Z" }),
    ]);
    assert.equal(out.length, 3);
    const same = out.find((r) => r.engines.length === 2)!;
    assert.deepEqual(same.engines.map((e) => e.answerId), ["a", "b"]);
    assert.equal(same.old, true);
    assert.equal(same.market, null);
  });

  it("a predicted list alone has no brand state; the best real engine speaks for the run", () => {
    const predicted = h.groupRuns([summary({ id: "p", runId: "r", engine: "google_predicted", createdAt: "2026-10-30T10:00:00.000Z", fanOut: ["x"] })]);
    assert.equal(predicted[0].brand, "none");
    const mixed = h.groupRuns([
      summary({ id: "p", runId: "r", engine: "google_predicted", createdAt: "2026-10-30T10:00:00.000Z" }),
      summary({ id: "n", runId: "r", engine: "chatgpt", createdAt: "2026-10-30T10:00:00.000Z", brand: { cited: false, mentioned: true, position: null } }),
    ]);
    assert.equal(mixed[0].brand, "named");
    assert.deepEqual(mixed[0].brandCounts, { cited: 0, named: 1, absent: 0, answers: 1 }, "the predicted list is not an answer");
  });

  it("a run record adds who failed and the market; every engine failing is still a lookup; answers all dropped is not", () => {
    const rec = (o: Partial<import("../history").RunRecord>): import("../history").RunRecord => ({ id: "r", kwKey: "best crm", keyword: "best crm", market: MARKET, engines: ["chatgpt", "gemini"], failed: [], answered: 1, cost: 0, createdAt: "2026-10-30T10:00:00.000Z", ...o });
    const part = h.groupRuns([summary({ id: "a", runId: "r", engine: "chatgpt", createdAt: "2026-10-30T10:00:00.000Z" })], [rec({ failed: [{ engine: "gemini", message: "DataForSEO is having trouble right now." }] })]);
    assert.deepEqual(part[0].engines.map((e) => [e.engine, e.failed]), [["chatgpt", null], ["gemini", "DataForSEO is having trouble right now."]]);
    assert.deepEqual(part[0].market, MARKET);
    assert.equal(part[0].trimmed, false);
    const allFailed = h.groupRuns([], [rec({ answered: 0, failed: [{ engine: "chatgpt", message: "x" }] })]);
    assert.equal(allFailed.length, 1);
    assert.equal(allFailed[0].searches, 0);
    assert.deepEqual(h.groupRuns([], [rec({ answered: 2 })]), [], "its answers are gone: nothing to open");
    assert.equal(h.groupRuns([summary({ id: "a", runId: "r", engine: "chatgpt", createdAt: "2026-10-30T10:00:00.000Z" })], [rec({ answered: 2 })])[0].trimmed, true, "one of two answers is left");
  });
});

describe("what changed since the previous run", () => {
  const run = (id: string, at: string, engines: Partial<import("../history").AnswerSummary>[]) => engines.map((e, i) => summary({ id: `${id}-${i}`, runId: id, engine: "chatgpt", createdAt: at, ...e, searches: e.fanOut?.length ?? 0 }));

  it("new, gone and the same, per engine, each against its own newest earlier run", () => {
    const all = h.groupRuns([
      ...run("r3", "2026-10-30T10:00:00.000Z", [{ engine: "chatgpt", fanOut: ["a", "new one"], brand: { cited: true, mentioned: true, position: 1 } }, { engine: "gemini", fanOut: ["g1"] }]),
      ...run("r2", "2026-10-20T10:00:00.000Z", [{ engine: "gemini", fanOut: ["g1", "g2"] }]),
      ...run("r1", "2026-10-10T10:00:00.000Z", [{ engine: "chatgpt", fanOut: ["A", "old one"], brand: { cited: false, mentioned: true, position: null } }]),
    ]);
    const changes = h.changesSince(all, "r3");
    const cg = changes.find((c) => c.engine === "chatgpt")!;
    assert.equal(cg.status, "compared");
    assert.equal(cg.previous!.id, "r1", "ChatGPT's last answer was in r1, not the newer r2");
    assert.deepEqual([cg.added, cg.gone, cg.same], [["new one"], ["old one"], 1], "folded: A is a");
    assert.deepEqual([cg.brandBefore, cg.brandAfter, cg.brandChanged], ["named", "cited", true]);
    const ge = changes.find((c) => c.engine === "gemini")!;
    assert.equal(ge.previous!.id, "r2");
    assert.deepEqual([ge.added, ge.gone, ge.same, ge.brandChanged], [[], ["g2"], 1, false]);
  });

  it("predicted is never compared with real: same keyword, Google predicted against ChatGPT never happens, and predicted has no brand change", () => {
    const all = h.groupRuns([
      ...run("r2", "2026-10-30T10:00:00.000Z", [{ engine: "google_predicted", predicted: true, answered: false, fanOut: ["p1", "p2"] }]),
      ...run("r1", "2026-10-10T10:00:00.000Z", [{ engine: "chatgpt", fanOut: ["p1"], brand: { cited: true, mentioned: true, position: 1 } }]),
    ]);
    const changes = h.changesSince(all, "r2");
    const p = changes.find((c) => c.engine === "google_predicted")!;
    assert.equal(p.status, "first", "the only earlier run is a real engine's: nothing to compare with");
    assert.equal(p.previous, null);
    assert.equal(p.brandChanged, false);
    assert.equal(changes.find((c) => c.engine === "chatgpt")!.status, "not_asked");

    const twoPredicted = h.groupRuns([
      ...run("r3", "2026-10-31T10:00:00.000Z", [{ engine: "google_predicted", predicted: true, answered: false, fanOut: ["p1", "p9"] }]),
      ...run("r2", "2026-10-30T10:00:00.000Z", [{ engine: "google_predicted", predicted: true, answered: false, fanOut: ["p1", "p2"] }]),
    ]);
    const pp = h.changesSince(twoPredicted, "r3")[0];
    assert.equal(pp.status, "compared");
    assert.deepEqual([pp.added, pp.gone, pp.brandBefore, pp.brandAfter], [["p9"], ["p2"], null, null]);
  });

  it("an engine that reported no searches (Perplexity, real: null) is said, not counted as everything gone", () => {
    const all = h.groupRuns([...run("r2", "2026-10-30T10:00:00.000Z", [{ engine: "perplexity", fanOut: [] }]), ...run("r1", "2026-10-10T10:00:00.000Z", [{ engine: "perplexity", fanOut: ["was here"] }])]);
    const c = h.changesSince(all, "r2")[0];
    assert.equal(c.status, "no_searches");
    assert.deepEqual(c.gone, []);
  });

  it("ChatGPT's one long search coming back reworded is reworded, not one new and one gone", () => {
    const reworded = "best SEO tools small business 2026 pricing comparison features Rankwell Linkora Serpio Keyfinch";
    const d = h.diffSearches([REAL_LONG], [reworded, "something else entirely"]);
    assert.deepEqual(d.reworded, [{ from: REAL_LONG, to: reworded }]);
    assert.deepEqual(d.added, ["something else entirely"]);
    assert.deepEqual(d.gone, []);
    // Short searches sharing most of their few words are different questions, not a rewording.
    const short = h.diffSearches(["free seo tools for small business"], ["seo tools pricing for small business"]);
    assert.deepEqual([short.added, short.gone, short.reworded], [["seo tools pricing for small business"], ["free seo tools for small business"], []]);
    const failed = h.changesSince(h.groupRuns([], [{ id: "r", kwKey: "k", keyword: "k", market: null, engines: ["chatgpt"], failed: [{ engine: "chatgpt", message: "x" }], answered: 0, cost: 0, createdAt: "2026-10-30T10:00:00.000Z" }]), "r");
    assert.equal(failed[0].status, "failed");
  });
});

describe("the History tab's rows", () => {
  const rows = [
    h.historyRowOfRun(h.groupRuns([summary({ id: "a", runId: "r1", engine: "chatgpt", keyword: "alpha", kwKey: "alpha", createdAt: "2026-10-30T10:00:00.000Z", fanOut: ["q1"], cost: 0.004, brand: { cited: true, mentioned: true, position: 1 } })])[0]),
    h.historyRowOfRun(h.groupRuns([summary({ id: "b", runId: "r2", engine: "gemini", keyword: "beta", kwKey: "beta", createdAt: "2026-10-29T10:00:00.000Z", fanOut: ["q1", "q2", "q3"], cost: 0.05 })])[0]),
    h.historyRowOfCheck({ kwKey: "gamma", keyword: "gamma", searches: 2, engines: ["chatgpt"], lastSeen: "2026-10-28T10:00:00.000Z", brand: "named" }),
  ];
  it("newest first; sorts by every sortable column; a check row has no cost of its own and sinks", () => {
    assert.deepEqual(h.queryHistory(rows, {}).rows.map((r) => r.keyword), ["alpha", "beta", "gamma"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "when", dir: "asc" }).rows.map((r) => r.keyword), ["gamma", "beta", "alpha"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "searches", dir: "desc" }).rows.map((r) => r.keyword), ["beta", "gamma", "alpha"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "brand", dir: "desc" }).rows.map((r) => r.keyword), ["alpha", "gamma", "beta"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "cost", dir: "desc" }).rows.map((r) => r.keyword), ["beta", "alpha", "gamma"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "cost", dir: "asc" }).rows.map((r) => r.keyword), ["alpha", "beta", "gamma"]);
    assert.deepEqual(h.queryHistory(rows, { sort: "__proto__" }).rows.map((r) => r.keyword), ["alpha", "beta", "gamma"], "an unknown column is the default order");
  });
  it("search and engine filter; pages", () => {
    assert.deepEqual(h.queryHistory(rows, { search: "  BET " }).rows.map((r) => r.keyword), ["beta"]);
    assert.deepEqual(h.queryHistory(rows, { engine: "gemini" }).rows.map((r) => r.keyword), ["beta"]);
    const paged = h.queryHistory(rows, { size: 10, page: 99 });
    assert.deepEqual([paged.page, paged.pages, paged.total], [1, 1, 3]);
  });
  it("an answer reads as text: images and link targets out, lines kept", () => {
    assert.equal(h.answerPlain("# Title\n\nSee **Rankwell** [Visit](https://x.example/a) ![img](https://y.example/i.png)\n\n\n\nNext"), "Title\n\nSee Rankwell Visit \n\nNext");
  });
});

describe("a run, saved and read back", () => {
  function stub() {
    const calls = { chatgpt: 0, llm: 0, ai: 0 };
    svc.setFanoutTestDeps({
      dfsReady: async () => true,
      ai: async () => ({ ready: true, label: "Claude plan", plan: true }),
      model: async () => "gemini-2.5-flash-lite",
      chatgpt: async () => (calls.chatgpt++, { result: { result: [{ model: "gpt-5", markdown: "An answer naming Kelmio.", fan_out_queries: [REAL_LONG], sources: [{ url: "https://rival.example/a", title: "Rival" }], search_results: [{ url: "https://pool.example/b" }] }] }, cost: 0.004 }),
      // Perplexity can answer with fan_out_queries null.
      llm: async (provider) => (calls.llm++, provider === "perplexity" ? { model: "sonar", answer: "text", sources: [{ url: "https://rival.example/p", title: "P" }], fanOut: [], cost: 0.006 } : { model: "gemini-2.5-flash-lite", answer: "text", sources: [], fanOut: ["best crm", "free crm"], cost: 0.035 }),
      complete: async () => (calls.ai++, '{"queries":[{"query":"crm pricing","type":"recency"}]}'),
      now: () => new Date("2026-10-30T12:00:00.000Z"),
    });
    return calls;
  }

  it("every answer of a run carries its id and market; the run is read back as it happened, spending nothing", async () => {
    const calls = stub();
    const scope = "run-read.example";
    const q = await svc.quoteFanout(["chatgpt", "gemini", "perplexity", "google_predicted"]);
    const out = await svc.runFanout({ scope, target: "kelmio.example", keyword: "Best  CRM", engines: ["chatgpt", "gemini", "perplexity", "google_predicted"], market: { locationName: "Germany", languageCode: "de" }, approvedHigh: q.high, approvedAi: true });
    assert.ok(out.runId);
    assert.ok(out.answers.every((a) => a.runId === out.runId && a.market?.locationName === "Germany"));
    const spent = { ...calls };

    const view = await runs.keywordView(scope, "best crm");
    assert.equal(view.keyword, "Best CRM", "matched on the folded keyword, shown as it was asked");
    assert.equal(view.runs.length, 1);
    assert.equal(view.run!.id, out.runId);
    assert.deepEqual(view.run!.answers.map((a) => a.engine), ["chatgpt", "gemini", "perplexity", "google_predicted"]);
    assert.deepEqual(view.run!.market, { locationName: "Germany", languageCode: "de" });
    assert.deepEqual(view.run!.answers.find((a) => a.engine === "perplexity")!.fanOut, [], "no searches reported: an empty list, not an error");
    assert.equal(view.changes.find((c) => c.engine === "chatgpt")!.status, "first");
    assert.deepEqual(calls, spent, "reading a saved keyword calls nothing");
  });

  it("a second run never overwrites the first; the page opens the one asked for, and says when one is gone", async () => {
    stub();
    const scope = "run-again.example";
    const ask = async () => svc.runFanout({ scope, target: "kelmio.example", keyword: "crm", engines: ["chatgpt"], market: MARKET, approvedHigh: 0.004, approvedAi: false });
    const first = await ask();
    svc.setFanoutTestDeps({ dfsReady: async () => true, now: () => new Date("2026-10-31T12:00:00.000Z"), chatgpt: async () => ({ result: { result: [{ markdown: "again", fan_out_queries: ["a different search"] }] }, cost: 0.004 }) });
    const second = await ask();
    const view = await runs.keywordView(scope, "crm");
    assert.deepEqual(view.runs.map((r) => r.id), [second.runId, first.runId]);
    const old = await runs.keywordView(scope, "crm", first.runId);
    assert.equal(old.run!.id, first.runId);
    assert.deepEqual(old.run!.answers[0].fanOut, [REAL_LONG], "the first run reads exactly as it was saved");
    const gone = await runs.keywordView(scope, "crm", "no-such-run");
    assert.equal(gone.runMissing, true);
    assert.equal(gone.run!.id, second.runId);
    const newest = view.changes.find((c) => c.engine === "chatgpt")!;
    assert.deepEqual([newest.previous!.id, newest.added, newest.gone], [first.runId, ["a different search"], [REAL_LONG]]);
  });

  it("every engine failing is a saved lookup with its reasons, and no answer", async () => {
    svc.setFanoutTestDeps({ dfsReady: async () => true, chatgpt: async () => Promise.reject(new Error("dataforseo 500: upstream down")) });
    const scope = "run-failed.example";
    const out = await svc.runFanout({ scope, target: "kelmio.example", keyword: "crm", engines: ["chatgpt"], market: MARKET, approvedHigh: 0.004, approvedAi: false });
    assert.deepEqual(out.answers, []);
    const view = await runs.keywordView(scope, "crm");
    assert.equal(view.runs.length, 1);
    assert.deepEqual(view.run!.failed.map((f) => f.engine), ["chatgpt"]);
    assert.match(view.run!.failed[0].message, /having trouble/);
    assert.deepEqual(view.run!.market, MARKET);
    assert.equal(view.run!.cost, 0);
  });

  it("an answer saved before this version, with no run or market, still reads back (no migration loses a row)", async () => {
    const scope = "old-row.example";
    const old = { id: "old-1", scope, keyword: "crm", engine: "chatgpt", model: "gpt-4o", text: "t", fanOut: ["q"], citations: [], pool: [], brand: { cited: false, mentioned: false, position: null }, predicted: false, cost: 0.004, createdAt: "2026-09-01T10:00:05.000Z" };
    await db.query("INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, data, created_at) VALUES ('old-1',$1,'crm','crm','chatgpt',$2::jsonb,'2026-09-01T10:00:05Z')", [scope, JSON.stringify(old)]);
    const view = await runs.keywordView(scope, "crm");
    assert.equal(view.runs.length, 1);
    assert.equal(view.runs[0].old, true);
    assert.equal(view.run!.market, null);
    assert.equal((await store.listFanoutAnswers(scope)).length, 1, "the contract F2's Grounding reads is unchanged");
    const reopened = await runs.keywordView(scope, "crm", view.runs[0].id);
    assert.equal(reopened.runMissing, false);
    assert.equal(reopened.run!.answers[0].id, "old-1");
  });
});

describe("upgrading a data folder from before this version", () => {
  it("adds the column and tables around the existing rows, and loses none", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { openDatabaseAt } = await import("../../../db/pg");
    const dir = mkdtempSync(path.join(tmpdir(), "ranknest-fanout-upgrade-"));
    let opened = await openDatabaseAt(dir);
    // As an older version left it: no run_id, no fanout_runs, no drop counters.
    await opened.handle.query("ALTER TABLE fanout_answers DROP COLUMN run_id");
    await opened.handle.query("DROP TABLE fanout_runs");
    await opened.handle.query("ALTER TABLE fanout_state DROP COLUMN answers_dropped, DROP COLUMN predicted_dropped");
    await opened.handle.query("INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, data) VALUES ('kept', 's', 'k', 'K', 'chatgpt', '{\"id\":\"kept\",\"fanOut\":[\"q\"]}'::jsonb)");
    await opened.handle.query("INSERT INTO fanout_state (scope, pruned) VALUES ('s', 7)");
    await opened.close();
    opened = await openDatabaseAt(dir);
    const { rows } = await opened.handle.query<{ id: string; run_id: string | null }>("SELECT id, run_id FROM fanout_answers");
    assert.deepEqual(rows, [{ id: "kept", run_id: null }]);
    const st = await opened.handle.query<{ pruned: number; answers_dropped: number }>("SELECT pruned, answers_dropped FROM fanout_state WHERE scope='s'");
    assert.deepEqual(st.rows, [{ pruned: 7, answers_dropped: 0 }]);
    assert.equal((await opened.handle.query("SELECT 1 FROM fanout_runs")).rows.length, 0);
    await opened.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("hostile and odd keywords", () => {
  it("bounded, one line, no NUL, a plain string everywhere: nothing throws and nothing runs", async () => {
    const scope = "hostile.example";
    const evil = `<img src=x onerror=alert(1)>' OR 1=1; --\u0000 %_\\ ${"x".repeat(5000)}`;
    const clean = runs.cleanKeywordText(evil);
    assert.ok(clean.length <= runs.KEYWORD_MAX);
    assert.ok(!clean.includes("\u0000"));
    const view = await runs.keywordView(scope, evil, "'; DROP TABLE fanout_answers; --");
    assert.equal(view.keyword, clean);
    assert.deepEqual(view.runs, []);
    assert.equal(view.runMissing, true);
    assert.deepEqual(await runs.suggestKeywords(scope, evil), []);
    assert.equal((await runs.keywordView(scope, "   ")).key, "");
    assert.equal((await db.query("SELECT 1 FROM fanout_answers LIMIT 1")).rows.length >= 0, true, "the table is still there");
  });

  it("suggestions: contains what was typed, starts-with first, wildcards are literal", async () => {
    const scope = "suggest.example";
    const now = new Date();
    await store.recordHits(scope, [
      { query: "q1", engine: "chatgpt", keyword: "best crm tools", brand: "absent" },
      { query: "q2", engine: "chatgpt", keyword: "crm pricing", brand: "absent" },
      { query: "q3", engine: "chatgpt", keyword: "100% free crm", brand: "absent" },
      { query: "q4", engine: "chatgpt", keyword: "snake_case guide", brand: "absent" },
    ], "s", now);
    const typed = async (t: string) => (await runs.suggestKeywords(scope, t)).map((s) => s.keyword);
    assert.equal((await typed("crm"))[0], "crm pricing", "starts with it comes first");
    assert.equal((await typed("crm")).length, 3);
    assert.deepEqual(await typed("100%"), ["100% free crm"]);
    assert.deepEqual(await typed("%"), ["100% free crm"], "% is a percent sign, not 'everything'");
    assert.deepEqual(await typed("_"), ["snake_case guide"], "_ is an underscore, not 'any character'");
    assert.equal((await typed("")).length, 4, "nothing typed: the newest saved keywords");
    assert.deepEqual(await runs.suggestKeywords("other.example", "crm"), [], "another Brain's keywords are not suggested");
  });
});

describe("searches seen without a lookup", () => {
  it("a check's searches are listed with their date and origin; a search only a lookup produced is not; check keywords make their own rows", async () => {
    const scope = "seen.example";
    const set = await vis.ensureSet({ scope, target: scope, own: true, brand: "seen" });
    await vis.saveKeywords(set.id, [...mergeKeywords(new Map(), [{ keyword: "best crm", source: "paste" }], []).values()]);
    await db.query(`INSERT INTO aivis_runs (id, set_id, scope, target, status, platforms) VALUES ('seen-run', $1, $2, $2, 'done', '["chatgpt"]'::jsonb)`, [set.id, scope]);
    await store.recordHits(scope, [{ query: "from a check", engine: "chatgpt", keyword: "best crm", brand: "named" }], "seen-run", new Date("2026-10-20T10:00:00Z"));
    await store.recordHits(scope, [{ query: "from a lookup", engine: "chatgpt", keyword: "best crm", brand: "absent" }], "an-answer-id", new Date("2026-10-21T10:00:00Z"));
    await store.recordHits(scope, [{ query: "from mentions", engine: "chatgpt", keyword: "best crm", brand: "cited" }], "mentions:m1", new Date("2026-10-22T10:00:00Z"));
    const seen = await runs.seenSearches(scope, keywordKey("Best CRM"));
    assert.deepEqual(seen.map((s) => [s.query, s.origins]), [["from mentions", ["mentions"]], ["from a check", ["check"]]]);
    assert.equal(seen[1].lastSeen, "2026-10-20T10:00:00.000Z");
    const view = await runs.keywordView(scope, "best crm");
    assert.deepEqual(view.runs, [], "no lookup, and no answer text");
    assert.equal(view.seen.length, 2);
    const rows = await runs.checkKeywordRows(scope);
    assert.deepEqual(rows.map((r) => [r.keyword, r.searches, r.brand, r.engines]), [["best crm", 1, "named", ["chatgpt"]]], "only what a check saw");
    assert.equal(h.historyRowOfCheck(rows[0]).cost, null);
    assert.equal(h.historyRowOfCheck(rows[0]).kind, "check");
    assert.deepEqual(await runs.trackedAmong(set.id, ["best crm", "not tracked"]), ["best crm"]);
  });
});

describe("what is kept", () => {
  it("1,000 paid answers and 100 predicted lists per Brain; what went is counted, by class", async () => {
    assert.equal(store.ANSWERS_KEPT, 1000);
    assert.equal(store.PREDICTED_KEPT, 100);
    const scope = "keep.example";
    await db.query(
      `INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, data, created_at)
       SELECT 'p' || g, $1, 'k', 'k', 'chatgpt', jsonb_build_object('id', 'p' || g, 'engine', 'chatgpt', 'keyword', 'k', 'fanOut', '[]'::jsonb), '2026-01-01'::timestamptz + (g || ' minutes')::interval FROM generate_series(1, 1002) g`,
      [scope],
    );
    const answer = (id: string, engine: "chatgpt" | "google_predicted") => ({ id, scope, keyword: "k", engine, model: null, text: "", fanOut: [], citations: [], pool: [], brand: { cited: false, mentioned: false, position: null }, predicted: engine === "google_predicted", cost: 0, createdAt: "2026-10-30T10:00:00.000Z" });
    await store.saveFanoutAnswer(answer("newest", "chatgpt"));
    let limits = await runs.answerLimits(scope);
    assert.deepEqual([limits.paid, limits.paidDropped, limits.predicted, limits.predictedDropped], [1000, 3, 0, 0]);
    assert.equal((await db.query("SELECT 1 FROM fanout_answers WHERE id='p1'")).rows.length, 0, "the oldest went");
    assert.equal((await db.query("SELECT 1 FROM fanout_answers WHERE id='newest'")).rows.length, 1);
    for (let i = 0; i < store.PREDICTED_KEPT + 2; i++) await store.saveFanoutAnswer({ ...answer(`pr${i}`, "google_predicted"), createdAt: new Date(Date.UTC(2026, 9, 30, 11, i)).toISOString() });
    limits = await runs.answerLimits(scope);
    assert.deepEqual([limits.paid, limits.paidDropped, limits.predicted, limits.predictedDropped], [1000, 3, 100, 2], "predicted lists never push out a paid answer");
  });
});

describe("at 1,000 runs", () => {
  it("the keyword's page, the history and Grounding's list stay fast", async () => {
    const scope = "big-runs.example";
    const text = "An answer of realistic length. ".repeat(250);
    await db.query(
      `INSERT INTO fanout_answers (id, scope, kw_key, keyword, engine, run_id, data, created_at)
       SELECT 'big-run-' || g, $1::text, 'crm', 'crm', e.engine, 'run-' || g,
              jsonb_build_object('id', 'big-run-' || g, 'scope', $1::text, 'keyword', 'crm', 'engine', e.engine, 'runId', 'run-' || g, 'text', $2::text, 'fanOut', jsonb_build_array('search ' || g, 'shared search'), 'citations', '[]'::jsonb, 'pool', '[]'::jsonb,
                'brand', jsonb_build_object('cited', g % 2 = 0, 'mentioned', false, 'position', NULL), 'predicted', false, 'cost', 0.004, 'market', jsonb_build_object('locationName', 'United States', 'languageCode', 'en'), 'createdAt', ('2026-01-01'::timestamptz + (g || ' minutes')::interval)::text),
              '2026-01-01'::timestamptz + (g || ' minutes')::interval
         FROM generate_series(1, 1000) g, (VALUES ('chatgpt')) e(engine)`,
      [scope, text],
    );
    let t = Date.now();
    const view = await runs.keywordView(scope, "crm");
    const keywordMs = Date.now() - t;
    assert.equal(view.runs.length, 1000);
    assert.equal(view.changes[0].status, "compared");

    t = Date.now();
    const lookups = h.groupRuns(await runs.answerSummaries(scope), await runs.runRecords(scope)).map(h.historyRowOfRun);
    const page = h.queryHistory(lookups, { sort: "brand", dir: "desc", page: 3, size: 50 });
    const historyMs = Date.now() - t;
    assert.equal(page.total, 1000);
    assert.equal(page.rows.length, 50);

    t = Date.now();
    assert.equal((await store.listFanoutAnswers(scope)).length, 1000);
    const groundingMs = Date.now() - t;
    console.log(`at 1,000 runs: keyword page ${keywordMs} ms, history ${historyMs} ms, Grounding's listFanoutAnswers ${groundingMs} ms`);
    assert.ok(keywordMs < 1500, `keyword page ${keywordMs} ms`);
    assert.ok(historyMs < 1500, `history ${historyMs} ms`);
    assert.ok(groundingMs < 1500, `Grounding's list ${groundingMs} ms`);
  });
});
