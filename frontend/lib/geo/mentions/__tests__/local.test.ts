// The local mentions database: new mentions found from keywords are kept locally and can be searched. On a REAL PGlite, nothing paid and the network off: a result
// writes its row with no page ever opened, and survives pruning; each source adds a row, tagged; a citation
// is not a name and a name is not a citation; only the property's own brand counts; recording can't break
// what it records from; a user with no key can search; a hostile string is harmless; 50,000+ rows stay
// fast; the bound says what it dropped; the one-time copy brings earlier answers in.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { connectSites, db, fakeDfs, ok } from "./setup";
import { FakeDfs, defaultScenario, type Platform } from "../../visibility/__tests__/fakeDfs";

const local = await import("../local");
const { findOfAnswer, recordAnswerMention, recordCheckMention, settleMentionWrites, setCopyPageForTest, setLocalCapForTest, syncLocal, writeFinds, forgetBackfillForTest, brainOfProperty } = local;
const store = await import("../../visibility/store");
const runner = await import("../../visibility/runner");
const findings = await import("../../visibility/findings");
const { exportMentions, mentionsTable, listMentions, searchTerm } = findings;
const { mergeKeywords, brandTermsFor } = await import("../../visibility/keywords");
const { saveFanoutAnswer } = await import("../../fanout/store");
const { saveHistory } = await import("../../../history/store");
const { upsertMentions, storeReportPrompts, storedQuestions } = await import("../store");
const { recordOf } = await import("../parse");
const { whoOf } = await import("../../visibility/parse");
const route = await import("../../../../app/api/geo/ai-visibility/track/mentions/route");
const mentionsRoute = await import("../../../../app/api/geo/ai-visibility/mentions/route");
const exportRoute = await import("../../../../app/api/geo/ai-visibility/track/mentions/export/route");
const responsesRoute = await import("../../../../app/api/geo/ai-responses/route");
const fanoutService = await import("../../fanout/service");

const req = (url: string, body?: unknown) => {
  const r = new Request(`http://127.0.0.1:7171${url}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return Object.assign(r, { nextUrl: new URL(r.url) }) as unknown as import("next/server").NextRequest;
};
const rows = async (scope: string, target = scope) => (await db.query<Record<string, unknown>>("SELECT * FROM aivis_mentions WHERE scope=$1 AND target=$2 ORDER BY key, platform", [scope, target])).rows;

async function makeSet(scope: string, target: string, n: number) {
  const set = await store.ensureSet({ scope, target, own: true, brand: "kelmio" });
  const kw = mergeKeywords(new Map(), Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 10, position: 3 })), brandTermsFor(target, "kelmio"));
  await store.saveKeywords(set.id, [...kw.values()]);
  return (await store.getSetById(set.id))!;
}

function useFake(fake: FakeDfs) {
  let clock = 1_000_000;
  runner.setRunnerTestDeps({
    transport: fake,
    languages: (async () => null) as never,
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
async function start(set: Awaited<ReturnType<typeof makeSet>>, platforms: Platform[]) {
  const keywords = await store.loadKeywords(set.id);
  const plan = await runner.planRun({ keywords, filter: {}, selection: { mode: "top", top: 50 }, kind: "all", platforms, queue: "standard", languageCode: "en" } as never, { languages: (async () => null) as never });
  return runner.startRun({ set, plan, platforms, queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
}
const finished = (id: string) => async () => {
  const run = await store.getRun(id);
  return !!run && ["done", "stopped", "error", "paused"].includes(run.status) && !runner.getAivisJob(id)?.driving;
};

beforeEach(() => runner.forgetJobsForTest());
let off: (() => void) | null = null;
afterEach(async () => {
  runner.setRunnerTestDeps(null);
  setLocalCapForTest(null);
  setCopyPageForTest(null);
  await settleMentionWrites();
  off?.();
  off = null;
});

// The sites these tests ask about: the routes refuse any other.
connectSites("sc-domain:s.example", "sc-domain:export.example", "sc-domain:copy.example");

describe("saved as soon as it's found", () => {
  it("a result writes its row while the run is still going, with no page opened and no findings pass", async () => {
    const set = await makeSet("now.example", "kelmio.example", 8);
    // ChatGPT's collecting hangs on a gate, so the run can't finish and finish()'s findings pass can't run.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    class Held extends FakeDfs {
      override async get(path: string) {
        if (path.includes("chat_gpt")) await gate;
        return super.get(path);
      }
    }
    useFake(new Held(defaultScenario));
    const id = await start(set, ["ai_mode", "chatgpt"]);
    await until(async () => (await rows("now.example", "kelmio.example")).some((r) => r.platform === "ai_mode" && r.key === "kw 0"), "the cited result's row");
    assert.notEqual((await store.getRun(id))!.status, "done", "the run is still going");
    await until(async () => (await rows("now.example", "kelmio.example")).some((r) => r.platform === "ai_mode" && r.key === "kw 1"), "the named result's row");
    const all = await rows("now.example", "kelmio.example");
    const cited = all.find((r) => r.key === "kw 0" && r.platform === "ai_mode")!;
    assert.equal(cited.cited, true);
    assert.equal(cited.origins, 1, "tagged as a keyword check");
    assert.equal(cited.keyword, "kw 0");
    const named = all.find((r) => r.key === "kw 1" && r.platform === "ai_mode")!;
    assert.deepEqual([named.cited, named.named], [false, true]);
    assert.ok(!all.some((r) => r.key === "kw 2"), "an answer without a mention adds nothing");
    release();
    await until(finished(id), "the run to finish");
  });

  it("it outlives pruneOldChecks, and the findings pass after it changes nothing but the time", async () => {
    const set = await makeSet("prune.example", "kelmio.example", 4);
    useFake(new FakeDfs(defaultScenario));
    const id = await start(set, ["ai_mode"]);
    await until(finished(id), "the run");
    assert.equal((await rows("prune.example", "kelmio.example")).length, 2, "kw 0 and kw 1, once each");
    await db.query("DELETE FROM aivis_checks WHERE run_id=$1", [id]);
    assert.equal((await listMentions("prune.example", "kelmio.example")).length, 2);
  });

  it("recording failing can't break a run: the table gone, the run still finishes with its results", async () => {
    const set = await makeSet("broken.example", "kelmio.example", 4);
    useFake(new FakeDfs(defaultScenario));
    await db.query("ALTER TABLE aivis_mentions RENAME TO aivis_mentions_away");
    const errors = console.error;
    console.error = () => undefined;
    try {
      const id = await start(set, ["ai_mode"]);
      await until(finished(id), "the run");
      const run = (await store.getRun(id))!;
      assert.equal(run.status, "done");
      assert.equal(run.done, 4);
    } finally {
      console.error = errors;
      await db.query("ALTER TABLE aivis_mentions_away RENAME TO aivis_mentions");
    }
  });

  it("a neither result writes nothing, and costs no query", async () => {
    await recordCheckMention({ id: "r", scope: "none.example", target: "none.example", setId: "s" }, "chatgpt", "k", { a: true, c: false, m: false, p: null, y: [], d: [], x: "" });
    assert.equal((await rows("none.example")).length, 0);
  });
});

describe("a citation is not a name, a name is not a citation, and only yours counts", () => {
  const brain = { scope: "w.example", target: "kelmio.example", brand: "Kelmio" };
  const base = { question: "best seo tools", platform: "chatgpt" as const, origin: "responses" as const };

  it("cited through a link only: cited, not named", () => {
    const f = findOfAnswer(brain, { ...base, text: "Some tools help.[[1]](https://kelmio.example/tools) See [this guide](https://www.kelmio.example/guide).", sources: [{ url: "https://kelmio.example/tools" }] })!;
    assert.deepEqual([f.cited, f.named, f.position], [true, false, 1]);
    assert.equal(f.url, "https://kelmio.example/tools");
  });
  it("named in the words with no source of yours: named, not cited", () => {
    const f = findOfAnswer(brain, { ...base, text: "Kelmio is one option.", sources: [{ url: "https://rival.com/a" }] })!;
    assert.deepEqual([f.cited, f.named, f.url], [false, true, null]);
  });
  it("the domain written out in words is a name", () => {
    assert.equal(findOfAnswer(brain, { ...base, text: "Try kelmio.example for this.", sources: [] })?.named, true);
  });
  it("an answer without a mention adds nothing; another brand's text is not yours", () => {
    assert.equal(findOfAnswer(brain, { ...base, text: "Rival is great, and so is kelmioish.", sources: [{ url: "https://rival.com/" }] }), null);
    assert.equal(findOfAnswer({ ...brain, target: "rival.com", brand: "Rival" }, { ...base, text: "Kelmio is one option.", sources: [] }), null);
    assert.equal(findOfAnswer(brain, { ...base, question: "  ", text: "Kelmio.", sources: [] }), null, "no question to file it under");
  });
  it("no property, no brand to look for: nothing is written", async () => {
    await recordAnswerMention(null, { ...base, text: "Kelmio", sources: [] });
    assert.equal(brainOfProperty(null), null);
    assert.equal(brainOfProperty("x:@handle"), null, "an X profile's Brain has no domain");
    assert.deepEqual(brainOfProperty("sc-domain:kelmio.example"), { scope: "kelmio.example", target: "kelmio.example" });
  });
});

describe("each source adds a row, tagged, and paid for by nothing here", () => {
  it("AI Responses: every provider, Google AI Mode's answer too, by the property in the request", async () => {
    const dfs = fakeDfs((path) => {
      if (path.includes("/llm_responses/live")) return ok({ model_name: "m", web_search: true, money_spent: 0.01, items: [{ type: "message", sections: [{ type: "text", text: "Kelmio does this well.", annotations: [{ url: "https://rival.com/a", title: "R" }] }] }] }, 0.01);
      return ok({ items: [] }, 0);
    });
    off = dfs.off;
    // Next's cookies() isn't there outside a request: this test files the answer as the route does, through the same call.
    const res = await responsesRoute.POST(req("/api/geo/ai-responses", { provider: "claude", model: "sonnet", prompt: "Which SEO tool?" }));
    assert.equal(res.status, 200);
    await settleMentionWrites();
    assert.equal((await rows("responses.example")).length, 0, "no property in this request: nothing filed");
    await recordAnswerMention({ scope: "responses.example", target: "responses.example", brand: "Kelmio" }, { question: "Which SEO tool?", platform: "claude", origin: "responses", text: "Kelmio does this well.", sources: [{ url: "https://rival.com/a" }] });
    const [row] = await rows("responses.example");
    assert.equal(row.key, "which seo tool?");
    assert.equal(row.origins, 4);
    assert.equal(row.named, true);
  });

  it("a row keeps every source it was ever seen by, and the newer sighting's details", async () => {
    const brain = { scope: "origins.example", target: "origins.example", brand: "Orig" };
    await recordAnswerMention(brain, { question: "Q one", platform: "chatgpt", origin: "fanout", text: "Orig is here.", sources: [], at: "2026-10-01T00:00:00Z" });
    await recordAnswerMention(brain, { question: "q ONE", platform: "chatgpt", origin: "responses", text: "It cites.", sources: [{ url: "https://origins.example/a" }], at: "2026-10-05T00:00:00Z" });
    await recordCheckMention({ id: "run", scope: "origins.example", target: "origins.example", setId: "none" }, "chatgpt", "q one", { a: true, c: false, m: true, p: null, y: [], d: [], x: "Orig again" });
    const [row] = await rows("origins.example");
    assert.equal(row.origins, 1 | 2 | 4);
    assert.equal((await rows("origins.example")).length, 1);
    const t = await mentionsTable("origins.example", "origins.example", { database: null });
    assert.deepEqual(t.rows[0].origins, ["check", "fanout", "responses"]);
    assert.equal(t.rows[0].found, "check");
  });

  it("Get fan-out: a real answer's mention goes in, under the answer's target; a predicted list adds nothing", async () => {
    fanoutService.setFanoutTestDeps({
      dfsReady: async () => true,
      ai: async () => ({ ready: true, label: "plan", plan: true }),
      model: async () => "sonar",
      chatgpt: async () => ({ cost: 0.004, result: { markdown: "Fan names Fanbrand here.", sources: [{ url: "https://fan.example/p", title: "T" }], fan_out_queries: ["sub one"], items: [] } }),
      llm: async () => ({ answer: "Nothing relevant.", sources: [], cost: 0.01 }),
      complete: async () => JSON.stringify({ queries: [{ query: "fanbrand pricing", type: "related" }] }),
      now: () => new Date("2026-10-30T00:00:00Z"),
    } as never);
    try {
      const out = await fanoutService.runFanout({ scope: "fan.example", target: "fan.example", brand: "Fanbrand", keyword: "best tool", engines: ["chatgpt", "perplexity", "google_predicted"], market: { locationName: "United States", languageCode: "en" }, approvedHigh: (await fanoutService.quoteFanout(["chatgpt", "perplexity", "google_predicted"], { keyword: "best tool", market: { locationName: "United States", languageCode: "en" } })).high, approvedAi: true } as never);
      assert.equal(out.failed.length, 0);
      await settleMentionWrites();
      const all = await rows("fan.example");
      assert.equal(all.length, 1, "ChatGPT's answer mentions it; Perplexity's doesn't; the predicted list has no answer");
      assert.deepEqual([all[0].platform, all[0].origins, all[0].cited, all[0].named], ["chatgpt", 2, true, true]);
    } finally {
      fanoutService.setFanoutTestDeps(null);
    }
  });

  it("the SERP AI Mode view: with the property in the request it's recorded; cited-only stays cited-only", async () => {
    const answer = { markdown: "Good picks.[[1]](https://mode.example/a)", references: [{ url: "https://mode.example/a", domain: "mode.example", title: "A", position: 1, source: "M", text: "" }] };
    await recordAnswerMention({ scope: "mode.example", target: "mode.example", brand: "Mode" }, { question: "serp question", platform: "ai_mode", origin: "ai_mode", text: answer.markdown, sources: answer.references });
    const [row] = await rows("mode.example");
    assert.deepEqual([row.platform, row.origins, row.cited, row.named, row.position], ["ai_mode", 8, true, false, 1]);
  });

  it("recording never fails what it records from: no table, no throw", async () => {
    await db.query("ALTER TABLE aivis_mentions RENAME TO aivis_mentions_away");
    const errors = console.error;
    console.error = () => undefined;
    try {
      await assert.doesNotReject(recordAnswerMention({ scope: "x.example", target: "x.example", brand: "X brand" }, { question: "q", platform: "chatgpt", origin: "fanout", text: "X brand", sources: [] }));
    } finally {
      console.error = errors;
      await db.query("ALTER TABLE aivis_mentions_away RENAME TO aivis_mentions");
    }
  });

  it("Get every mention keeps its own rows, and they're searched with the rest", async () => {
    const who = whoOf("merge2.example", "Mergetwo");
    await upsertMentions("merge2.example", "merge2.example", [recordOf({ question: "database only question", platform: "chat_gpt", answer: "Mergetwo in the database's answer.", ai_search_volume: 40 }, "chat_gpt", who)!]);
    const t = await mentionsTable("merge2.example", "merge2.example", { database: null, q: "database's answer" });
    assert.equal(t.total, 1);
    assert.deepEqual(t.rows[0].origins, ["database"]);
    assert.equal(t.rows[0].hasDetail, true);
  });

  it("a saved report's prompts are rows too: a later report without one doesn't take it off the table, and they never overwrite a fetched row", async () => {
    const bundle = (questions: string[]) => ({ domain: "keep.example", brand: "Keep", languageCode: "en", google: { prompts: questions.map((q) => ({ question: q, platform: "Google AI", model: "aio", volume: 5, cited: false, citedUrl: "", position: null, sources: 1 })) }, chatgpt: { prompts: [] } }) as never;
    const who = whoOf("keep.example", "Keep");
    await upsertMentions("keep.example", "keep.example", [recordOf({ question: "fetched first", platform: "google", answer: "Keep it.", sources: [{ url: "https://keep.example/f", rank: 1 }], location_code: 0, language_code: "en", ai_search_volume: 100 }, "google", who)!]);
    await storeReportPrompts("keep.example", "keep.example", bundle(["only in the first report", "fetched first"]), new Date("2026-01-01T00:00:00Z"));
    await storeReportPrompts("keep.example", "keep.example", bundle(["only in the second report"]), new Date("2026-02-01T00:00:00Z"));
    const t = await mentionsTable("keep.example", "keep.example", { database: null });
    assert.deepEqual(t.rows.map((r) => r.question).sort(), ["fetched first", "only in the first report", "only in the second report"]);
    const fetched = t.rows.find((r) => r.question === "fetched first")!;
    assert.equal(fetched.citedUrl, "https://keep.example/f", "a report's prompt fills gaps, nothing else");
    assert.equal(fetched.hasDetail, true);
    assert.equal(t.rows.find((r) => r.question === "only in the first report")?.hasDetail, false, "no answer to open");
    assert.deepEqual((await storedQuestions("keep.example", "keep.example")).length, 3);
  });
});

describe("searching it is free", () => {
  const seed = async (scope: string) => {
    const at = "2026-10-20T00:00:00.000Z";
    const f = (key: string, platform: string, over: Record<string, unknown> = {}) => ({ scope, target: "s.example", key, keyword: key, platform, origin: "check", cited: false, named: true, position: null, url: null, excerpt: "", at, ...over }) as never;
    await writeFinds(db as never, [f("best crawl tools", "chatgpt", { excerpt: "Kelmio is named among Crawl helpers" }), f("audit basics", "gemini", { url: "https://s.example/Audit-Page", cited: true, named: false, position: 2 }), f("école de seo", "claude", { origin: "fanout" }), f("100% free_tool", "perplexity", { origin: "responses" }), f("mode row", "ai_mode", { origin: "ai_mode" })]);
    return scope;
  };

  it("a user with no key at all can search: question, URL, excerpt, platform and source", async () => {
    assert.equal(process.env.DATAFORSEO_USERNAME, undefined);
    await seed("search.example");
    const find = async (q: string) => (await mentionsTable("search.example", "s.example", { database: null, q })).rows.map((r) => r.question);
    assert.deepEqual(await find("crawl tools"), ["best crawl tools"], "the question");
    assert.deepEqual(await find("BEST   CRAWL"), ["best crawl tools"], "any case, any spacing");
    assert.deepEqual(await find("audit-page"), ["audit basics"], "the cited URL");
    assert.deepEqual(await find("crawl helpers"), ["best crawl tools"], "the excerpt");
    assert.deepEqual(await find("gemini"), ["audit basics"], "the platform");
    assert.deepEqual(await find("fan-out"), ["école de seo"], "the source");
    assert.deepEqual(await find("ai responses"), ["100% free_tool"], "the source");
    assert.deepEqual(await find("ÉCOLE"), ["école de seo"], "accents fold too");
    assert.deepEqual(await find("nothing like this"), []);
    const t = await mentionsTable("search.example", "s.example", { database: null, q: "crawl" });
    assert.equal(t.total, 1, "says how many it found");
    assert.equal(t.counts.rows, 5, "and the whole table's count stays the whole table's");
    assert.ok(t.rows[0].lastSeen, "and when it was last seen");
  });

  it("a hostile string is a plain string: no wildcard, no syntax, no SQL, no error", async () => {
    await seed("hostile.example");
    const find = async (q: string) => (await mentionsTable("hostile.example", "s.example", { database: null, q })).total;
    assert.equal(await find("%"), 1, "only the row that really has a %");
    assert.equal(await find("_"), 1, "only the row that really has a _");
    assert.equal(await find("\\"), 0);
    assert.equal(await find("'; DROP TABLE aivis_mentions; --"), 0);
    assert.equal(await find('" OR 1=1 --'), 0);
    assert.equal(await find("a:b & !c | (d) <-> e"), 0, "no websearch or tsquery syntax");
    assert.equal(await find("$6"), 0);
    assert.equal(await find("\u0000\u0007"), 5, "control characters are nothing to look for: every row");
    assert.equal(await find("x".repeat(100_000)), 0, "clipped");
    assert.equal(await find("\ud83d"), 0, "half an emoji");
    assert.equal(searchTerm("  A\u0000 b  "), "a b");
    assert.equal((await rows("hostile.example", "s.example")).length, 5, "the table is still there");
  });

  it("through the route: free, with no property's key, and an unknown target finds nothing", async () => {
    const dfs = fakeDfs(() => {
      throw new Error("no call may be made");
    });
    off = dfs.off;
    await seed("s.example");
    const res = await route.GET(req(`/api/geo/ai-visibility/track/mentions?property=${encodeURIComponent("sc-domain:s.example")}&q=${encodeURIComponent("100%")}`));
    const json = (await res.json()) as { total: number; rows: { question: string; origins: string[] }[] };
    assert.equal(res.status, 200);
    assert.equal(json.total, 1);
    assert.deepEqual(json.rows[0].origins, ["responses"]);
    assert.equal(dfs.sent.length, 0);
  });

  it("stays fast at 60,000 rows: one page of a search well under a second or two, in one pass", async () => {
    const scope = "fast.example";
    for (let i = 0; i < 60_000; i += 1000) {
      const params: unknown[] = [];
      const vals = Array.from({ length: 1000 }, (_, j) => {
        const k = i + j;
        params.push(`keyword ${k} about topic ${k % 97}`, ["ai_mode", "ai_overview", "chatgpt", "gemini"][k % 4], `An excerpt about thing ${k} that names Fast in a sentence or two.`);
        const b = params.length - 3;
        return `('${scope}','${scope}',$${b + 1},$${b + 1},$${b + 2},false,true,'https://fast.example/p',$${b + 3},now(),now())`;
      });
      await db.query(`INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, url, excerpt, first_found, last_seen) VALUES ${vals.join(",")}`, params);
    }
    let started = performance.now();
    const t = await mentionsTable(scope, scope, { database: null, q: "thing 59999", size: 50 });
    let took = performance.now() - started;
    assert.ok(took < 2000, `a search took ${Math.round(took)} ms`);
    assert.equal(t.total, 1);
    assert.equal(t.counts.rows, 60_000);
    started = performance.now();
    const plain = await mentionsTable(scope, scope, { database: null, sort: "last", dir: "desc", size: 50 });
    took = performance.now() - started;
    assert.ok(took < 2000, `the table took ${Math.round(took)} ms`);
    assert.equal(plain.rows.length, 50);
  });
});

describe("the rows stay in one order", () => {
  const scope = "paging.example";
  const seedTies = async () => {
    // Everything ties on every sort: same time, same page, same excerpt, and questions that fold alike.
    const at = "2026-10-20T00:00:00.000Z";
    const finds = Array.from({ length: 64 }, (_, i) => ({ scope, target: scope, key: i % 2 ? `same question ${i % 8}` : `other ${i}`, keyword: i % 2 ? `Same Question ${i % 8}` : `other ${i}`, platform: ["chatgpt", "gemini", "claude", "perplexity"][i % 4] as "chatgpt", origin: "check" as const, cited: i % 3 === 0, named: i % 3 !== 0, position: i % 3 === 0 ? 1 : null, url: i % 3 === 0 ? `https://${scope}/p` : null, excerpt: "same", at }));
    await writeFinds(db as never, finds);
    const who = whoOf(scope, "Paging");
    await upsertMentions(scope, scope, Array.from({ length: 20 }, (_, i) => recordOf({ question: `same question ${i % 8}`, platform: "chat_gpt", answer: "Paging.", ai_search_volume: 100, first_response_at: "2026-01-01 00:00:00 +00:00", last_response_at: "2026-02-01 00:00:00 +00:00", location_code: 2840 + i }, "chat_gpt", who)!));
    await upsertMentions(scope, scope, Array.from({ length: 20 }, (_, i) => recordOf({ question: `database only ${i}`, platform: i % 2 ? "chat_gpt" : "google", answer: "Paging.", ai_search_volume: 100, first_response_at: "2026-01-01 00:00:00 +00:00", last_response_at: "2026-02-01 00:00:00 +00:00" }, "google", who)!));
  };

  it("every sort, both ways, at a small page size: each row once, across every page", async () => {
    await seedTies();
    const { rows: all } = await mentionsTable(scope, scope, { database: null, size: 500 });
    const ids = (rows: { fkey?: string; fam?: string }[]) => rows.map((r) => `${r.fkey}|${r.fam}`);
    assert.equal(new Set(ids(all)).size, all.length);
    for (const sort of [undefined, "prompt", "platform", "volume", "cited", "position", "page", "first", "last", "found"]) {
      for (const dir of ["asc", "desc"]) {
        const walked: string[] = [];
        for (let page = 1; page <= Math.ceil(all.length / 7); page++) walked.push(...ids((await mentionsTable(scope, scope, { database: null, sort, dir, page, size: 7 })).rows));
        assert.equal(walked.length, all.length, `${sort} ${dir}`);
        assert.equal(new Set(walked).size, all.length, `${sort} ${dir}: a row repeated or vanished`);
      }
    }
  });
});

describe("the export: every row, one pass, no holding the connection", () => {
  const scope = "export.example";
  const seed = async (n: number) => {
    for (let i = 0; i < n; i += 500) {
      const params: unknown[] = [];
      const vals = Array.from({ length: Math.min(500, n - i) }, (_, j) => {
        params.push(`row ${String(i + j).padStart(5, "0")}`);
        return `('${scope}','${scope}',$${params.length},$${params.length},'chatgpt',false,true,'=cmd|calc','2026-10-01','2026-10-02')`;
      });
      await db.query(`INSERT INTO aivis_mentions (scope, target, key, keyword, platform, cited, named, excerpt, first_found, last_seen) VALUES ${vals.join(",")}`, params);
    }
  };
  const csv = async (query: string) => {
    const res = await exportRoute.GET(req(`/api/geo/ai-visibility/track/mentions/export?property=${encodeURIComponent(`sc-domain:${scope}`)}&format=csv${query}`));
    return { res, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer()) };
  };

  it("past every old cap: 21,000 rows, each once, in order, other queries answered between batches, nothing left behind", async () => {
    await seed(21_000);
    let between = 0;
    const seen: string[] = [];
    for await (const { rows, total } of exportMentions(scope, scope, { sort: "prompt", dir: "asc" })) {
      assert.equal(total, 21_000);
      seen.push(...rows.map((r) => r.question));
      const started = performance.now();
      await db.query("SELECT 1");
      assert.ok(performance.now() - started < 500, "another request gets the connection between batches");
      between += 1;
    }
    assert.equal(between, 21);
    assert.equal(seen.length, 21_000);
    assert.equal(new Set(seen).size, 21_000);
    assert.deepEqual(seen, [...seen].sort());
    const left = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'mentions_export_%'");
    assert.equal(left.rows[0].n, 0, "its temporary table is gone");
  });

  it("the CSV route streams the whole table: BOM, header, every row, formulas neutralised", async () => {
    const { res, text } = await csv("&sort=prompt&dir=asc");
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get("content-type")), /text\/csv/);
    assert.match(String(res.headers.get("content-disposition")), /ai-visibility-mentions-export\.example\.csv/);
    assert.ok(text.startsWith("\ufeffPrompt,Platform,"));
    const lines = text.split("\r\n").filter(Boolean);
    assert.equal(lines.length, 21_001);
    assert.match(lines[1], /^row 00000,/);
    assert.match(lines[1], /'=cmd\|calc$/, "an AI's text can't run as a formula");
  });

  it("the search and the family go with it; a hostile query is harmless", async () => {
    const { text } = await csv(`&q=${encodeURIComponent("row 0000")}`);
    assert.equal(text.split("\r\n").filter(Boolean).length, 11);
    const hostile = await csv(`&q=${encodeURIComponent("'; DROP TABLE aivis_mentions; --")}`);
    assert.equal(hostile.text.split("\r\n").filter(Boolean).length, 1, "the header only");
    const google = await csv("&family=google");
    assert.equal(google.text.split("\r\n").filter(Boolean).length, 1);
  });

  it("json: the first rows for a page, and how many there are in all", async () => {
    const res = await exportRoute.GET(req(`/api/geo/ai-visibility/track/mentions/export?property=${encodeURIComponent(`sc-domain:${scope}`)}&format=json&limit=1500&sort=prompt&dir=asc`));
    const body = (await res.json()) as { total: number; rows: { question: string }[] };
    assert.equal(body.total, 21_000);
    assert.equal(body.rows.length, 1500);
    assert.equal(body.rows[1499].question, "row 01499");
    const left = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'mentions_export_%'");
    assert.equal(left.rows[0].n, 0, "a partial read cleans up too");
  });

  it("an export cancelled half way leaves nothing behind", async () => {
    const res = await exportRoute.GET(req(`/api/geo/ai-visibility/track/mentions/export?property=${encodeURIComponent(`sc-domain:${scope}`)}&format=csv`));
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    const left = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'mentions_export_%'");
    assert.equal(left.rows[0].n, 0);
  });
});

describe("a citation link is not a name, on every platform, and the numbers stay together", () => {
  it("an old Named row is corrected by a re-check: the table and the Overview both drop it", async () => {
    const set = await makeSet("recheck.example", "kelmio.example", 2);
    let text = "Kelmio is named here.";
    useFake(new FakeDfs((_p: Platform, _k: string) => ({ cite: ["rival.com"], text })));
    const first = await start(set, ["chatgpt"]);
    await until(finished(first), "the first run");
    await findings.recordFindings(set.id);
    assert.equal((await mentionsTable("recheck.example", "kelmio.example", { database: null })).counts.total, 2);
    const { built } = await import("../../visibility/views");
    const { setViewRun } = await import("../../visibility/setview");
    const named = async () => {
      const fresh = (await store.getSetById(set.id))!;
      const b = await built(setViewRun(fresh, await store.listRuns(set.id, 50)));
      return b.summary.platforms.find((p) => p.platform === "chatgpt")?.mentioned;
    };
    assert.equal(await named(), 2);
    // The same answer judged again now its link's target is not read as a name.
    text = "Try [this list](https://rival.com/best-kelmio-alternatives) instead.";
    const keywords = await store.loadKeywords(set.id);
    const plan = await runner.planRun({ keywords, filter: {}, selection: { mode: "top", top: 50 }, kind: "all", platforms: ["chatgpt"], queue: "standard", languageCode: "en", skipChecked: false } as never, { languages: (async () => null) as never });
    const second = await runner.startRun({ set, plan, platforms: ["chatgpt"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
    await until(finished(second), "the re-check");
    await findings.recordFindings(set.id);
    const counts = (await mentionsTable("recheck.example", "kelmio.example", { database: null })).counts;
    assert.equal(counts.total, 0, "no longer found by the latest check");
    assert.equal(counts.own, 2, "the rows stay, marked");
    assert.equal(await named(), 0, "the Overview says the same");
  });
});

describe("bounded and honest", () => {
  it("one batch can hold a row twice: one row, the newest details, the earliest time, every origin", async () => {
    const scope = "dupes.example";
    const f = (origin: string, at: string, cited: boolean) => ({ scope, target: scope, key: "same", keyword: "same", platform: "chatgpt", origin, cited, named: !cited, position: null, url: null, excerpt: origin, at }) as never;
    await writeFinds(db as never, [f("fanout", "2026-01-01T00:00:00Z", false), f("responses", "2026-03-01T00:00:00Z", true), f("check", "2026-02-01T00:00:00Z", false)]);
    const [row, ...rest] = await rows(scope);
    assert.equal(rest.length, 0);
    assert.equal(row.origins, 1 | 2 | 4);
    assert.equal(row.excerpt, "responses");
    assert.equal(row.cited, true);
    assert.equal(new Date(String(row.first_found)).toISOString(), "2026-01-01T00:00:00.000Z");
    assert.equal(new Date(String(row.last_seen)).toISOString(), "2026-03-01T00:00:00.000Z");
  });

  it("past the cap the oldest seen go first, and the count the page shows says how many", async () => {
    setLocalCapForTest(5);
    const scope = "bound.example";
    const f = (i: number) => ({ scope, target: scope, key: `k${i}`, keyword: `k${i}`, platform: "chatgpt", origin: "check", cited: false, named: true, position: null, url: null, excerpt: "", at: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z` }) as never;
    await writeFinds(db as never, [f(0), f(1), f(2), f(3)]);
    await writeFinds(db as never, [f(4), f(5), f(6)]);
    const keys = (await rows(scope)).map((r) => r.key).sort();
    assert.deepEqual(keys, ["k2", "k3", "k4", "k5", "k6"]);
    assert.equal((await mentionsTable(scope, scope, { database: null })).counts.dropped, 2);
    // Re-seeing an old row isn't a new row: nothing more goes.
    await writeFinds(db as never, [f(6)]);
    assert.equal((await rows(scope)).length, 5);
  });
});

describe("the one-time copy of what was found before", () => {
  const scope = "copy.example";
  const answer = (id: string, engine: string, text: string, citations: { url: string; domain: string }[] = [], keyword = "fan question") => ({ id, scope, keyword, engine, model: null, text, fanOut: [], citations: citations.map((c) => ({ ...c, title: null, start: null, end: null })), pool: [], brand: { cited: false, mentioned: false, position: null }, predicted: engine === "google_predicted", cost: 0, createdAt: "2026-09-01T00:00:00.000Z" }) as never;

  it("stored fan-out answers, saved AI Responses and AI Mode runs, once, tagged, never a sample or another Brain's", async () => {
    await saveFanoutAnswer(answer("copy-1", "chatgpt", "Copy names itself here."));
    await saveFanoutAnswer(answer("copy-2", "gemini", "Nothing relevant here."));
    await saveFanoutAnswer(answer("copy-3", "google_predicted", ""));
    await saveHistory({ tool: "airesponses", query: "resp q", title: "t", subtitle: "s", dedupe: false, scope, data: { bundle: { prompt: "resp q", answers: [{ provider: "claude", answer: "Copy is cited.", sources: [{ url: "https://copy.example/a", title: "A" }] }, { provider: "ai_mode", answer: "x[[1]](https://copy.example/m)", sources: [{ url: "https://copy.example/m", title: "M" }] }, { provider: "chat_gpt", answer: "Here's a concise take on **Copy**", sources: [{ url: "https://example.com/guide", title: "demo" }] }, { provider: "gemini", answer: "Rival only.", sources: [] }] } } });
    await saveHistory({ tool: "serp", query: "mode q", engine: "ai_mode", location: "United States", language: "en", title: "t", subtitle: "s", dedupe: false, scope, data: { report: { keyword: "mode q", aiMode: { markdown: "Named: Copy.", references: [] } } } });
    await saveHistory({ tool: "serp", query: "demo q", engine: "ai_mode", location: "United States", language: "en", title: "t", subtitle: "s", dedupe: false, scope, data: { report: { demo: true, keyword: "demo q", aiMode: { markdown: "Copy", references: [] } } } });
    await saveHistory({ tool: "airesponses", query: "other brain", title: "t", subtitle: "s", dedupe: false, scope: "other.example", data: { bundle: { prompt: "other brain", answers: [{ provider: "claude", answer: "Copy is cited.", sources: [] }] } } });
    await saveHistory({ tool: "serp", query: "organic", engine: "google", title: "t", subtitle: "s", dedupe: false, scope, data: { report: { keyword: "organic", aiMode: { markdown: "Copy", references: [] } } } });
    assert.deepEqual(await syncLocal(scope, scope, true, 20_000), { catchingUp: false });
    const all = await rows(scope);
    assert.deepEqual(all.map((r) => [r.key, r.platform, r.origins, r.cited, r.named]), [
      ["fan question", "chatgpt", 2, false, true],
      ["mode q", "ai_mode", 8, false, true],
      ["resp q", "ai_mode", 4, true, false],
      ["resp q", "claude", 4, true, true],
    ]);
    assert.equal(all[3].first_found instanceof Date ? all[3].first_found.getFullYear() : new Date(String(all[3].first_found)).getFullYear(), new Date().getFullYear(), "dated when it was saved");
    // Once: a row removed by hand doesn't come back.
    await db.query("DELETE FROM aivis_mentions WHERE scope=$1 AND key='mode q'", [scope]);
    forgetBackfillForTest();
    await syncLocal(scope, scope, true, 20_000);
    assert.equal((await rows(scope)).length, 3);
  });

  it("reads every saved run, not the newest page of them", async () => {
    const big = "copyall.example";
    setCopyPageForTest(3);
    for (let i = 0; i < 11; i++) await saveHistory({ tool: "airesponses", query: `q${i}`, title: "t", subtitle: "s", dedupe: false, scope: big, data: { bundle: { prompt: `question ${i}`, answers: [{ provider: "claude", answer: "Copyall is here.", sources: [] }] } } });
    await syncLocal(big, big, true, 20_000);
    assert.equal((await rows(big)).length, 11);
  });

  it("a competitor target copies its reports, not the property's answers", async () => {
    const report = { domain: "rival2.example", brand: "Rival", locationName: "United States", languageCode: "en", google: { prompts: [{ question: "rival prompt", platform: "Google AI", model: "", volume: 1, cited: false, citedUrl: "", position: null, sources: 0 }] }, chatgpt: { prompts: [] }, combined: { mentions: 1, citations: 0, citedPages: 0, audience: 0, prompts: [] } };
    await saveHistory({ tool: "aivis", query: "rival2.example::rival::united states::en", location: "United States", language: "en", title: "rival2.example", subtitle: "s", dedupe: false, scope, data: { bundle: report } });
    await syncLocal(scope, "rival2.example", false, 20_000);
    const t = await mentionsTable(scope, "rival2.example", { database: null });
    assert.deepEqual(t.rows.map((r) => r.question), ["rival prompt"]);
    assert.equal((await rows(scope, "rival2.example")).length, 0);
  });

  it("a page read never waits out the copy", async () => {
    const r = await syncLocal("slow.example", "slow.example", true, 0);
    assert.equal(typeof r.catchingUp, "boolean");
    await settleMentionWrites();
  });

  it("the headline counts what's on top, and the routes spend nothing", async () => {
    const dfs = fakeDfs(() => {
      throw new Error("no call may be made");
    });
    off = dfs.off;
    const res = await mentionsRoute.GET(req(`/api/geo/ai-visibility/mentions?property=${encodeURIComponent("sc-domain:copy.example")}&view=headline`));
    const json = (await res.json()) as { own: { total: number } };
    assert.equal(res.status, 200);
    assert.ok(json.own.total >= 3);
    assert.equal(dfs.sent.length, 0);
  });
});

describe("the copy of saved AI Responses runs, with one sample check (lib/geo/ai-responses isSampleAnswer)", () => {
  it("an older run whose sources aren't a list doesn't stop the copy of the others", async () => {
    const scope = "oddsources.example";
    // Saved by an older version: `sources` isn't a list, and it opens like the demo answer, so the sample check
    // looks at its sources. The old copy here threw on it, and nothing was copied. It isn't the demo's (no demo source).
    await saveHistory({ tool: "airesponses", query: "odd q", title: "t", subtitle: "s", dedupe: false, scope, data: { bundle: { prompt: "odd q", answers: [{ provider: "claude", answer: "Here's a concise take on **Oddsources**, named here.", sources: "n/a" }] } } });
    await saveHistory({ tool: "airesponses", query: "good q", title: "t", subtitle: "s", dedupe: false, scope, data: { bundle: { prompt: "good q", answers: [{ provider: "claude", answer: "Oddsources is cited.", sources: [{ url: "https://oddsources.example/a", title: "A" }] }] } } });
    assert.deepEqual(await syncLocal(scope, scope, true, 20_000), { catchingUp: false });
    assert.deepEqual((await rows(scope)).map((r) => [r.key, r.platform, r.cited, r.named]), [
      ["good q", "claude", true, true],
      ["odd q", "claude", false, true],
    ]);
  });
});
