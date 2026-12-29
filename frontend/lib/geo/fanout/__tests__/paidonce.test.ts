// The same paid work is paid for once, and nothing paid for is lost: lookups and the "what to write"
// analysis. Every paid call is counted. "At the same moment" means it: a paid call waits until both
// requests have had every chance to start one. The report's tests are in report.test.ts, and a real
// restart, with a killed process, is in restart.test.ts.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { connectSites, db, madeUp, scratch } from "./setup";

const svc = await import("../service");
const analyze = await import("../analyze");
const store = await import("../store");
const paid = await import("../paid");
const { planTokens } = await import("../opportunities");
const answerRoute = await import("../../../../app/api/geo/query-fan-out/answer/route");
const oppsRoute = await import("../../../../app/api/geo/query-fan-out/opportunities/route");

const DIR = path.join(scratch, "fanout-paid");
const MARKET = { locationName: "United States", languageCode: "en" };
const scraper = madeUp<{ tasks: { result: unknown[] }[] }>("chatgpt-scraper-task-get-advanced").tasks[0].result;
const post = (body: unknown) => new Request("http://app.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as unknown as import("next/server").NextRequest;
const get = (query: string) => Object.assign(new Request(`http://app.test/x?${query}`), { nextUrl: new URL(`http://app.test/x?${query}`) }) as unknown as import("next/server").NextRequest;
const records = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => n.endsWith(".json")) : []);
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(DIR, name), "utf8")) as { id: string; scope: string; property: string | null; parts: { name: string; state: string }[] };
const recordOf = (scope: string) => records().filter((n) => read(n).scope === scope);
const moment = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const inThisTest = new AsyncLocalStorage<{ asked: number }>();
/**
 * Runs something while the account's sites can't be checked, and makes sure that they were asked for.
 * Only for what it runs: the files' tests share one process, and others connect their own sites.
 */
async function whileUnchecked(run: () => Promise<unknown>): Promise<void> {
  const before = Object.getOwnPropertyDescriptor(globalThis, "__rnGscPropertyList")!;
  Object.defineProperty(globalThis, "__rnGscPropertyList", {
    ...before,
    get: () => {
      const now = inThisTest.getStore();
      if (!now) return before.get!();
      now.asked += 1;
      return { at: Date.now(), result: { properties: [], connected: true, unchecked: true } };
    },
  });
  const now = { asked: 0 };
  try {
    await inThisTest.run(now, run);
  } finally {
    Object.defineProperty(globalThis, "__rnGscPropertyList", before);
  }
  assert.ok(now.asked > 0, "it really asked for sites that can't be checked");
}

/** Counts every paid call. Each waits for `open`, if it's given. */
function stub(open: Promise<void> = Promise.resolve(), over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const pay = async (what: string) => {
    calls.push(what);
    await open;
  };
  svc.setFanoutTestDeps({
    dfsReady: async () => true,
    ai: async () => ({ ready: true, label: "OpenAI · gpt-4o-mini", plan: false }),
    model: async () => "model-1",
    chatgpt: async () => (await pay("chatgpt"), { result: { result: scraper }, cost: 0.004 }),
    llm: async (provider: string) => (await pay(provider), { model: "model-1", answer: "An answer.", sources: [], annotations: [], fanOut: ["best tents", "tent reviews"], cost: 0.02 }) as never,
    complete: async () => (await pay("ai"), '{"queries":[{"query":"tents near me","type":"related"}]}'),
    now: () => new Date("2026-12-01T12:00:00.000Z"),
    ...over,
  } as Parameters<typeof svc.setFanoutTestDeps>[0]);
  return calls;
}
async function order(over: Record<string, unknown> = {}) {
  const engines = (over.engines ?? ["chatgpt", "perplexity"]) as never[];
  const q = await svc.quoteFanout(engines, { market: MARKET });
  return { scope: "once.example", target: "once.example", keyword: "best tents", market: MARKET, engines, approvedHigh: q.high, approvedAi: q.aiCalls > 0, ...over } as Parameters<typeof svc.runFanout>[0];
}
async function whileBroken<T>(table: string, run: () => Promise<T>): Promise<T> {
  await db.query(`ALTER TABLE ${table} RENAME TO ${table}_broken`);
  try {
    return await run();
  } finally {
    await db.query(`ALTER TABLE ${table}_broken RENAME TO ${table}`);
  }
}
const code = (want: string) => (err: Error & { code?: string }) => {
  assert.equal(err.code, want, err.message);
  return true;
};
const refusedWith = async (res: Response, status: number, error: string) => {
  const body = (await res.json()) as { error: string; lose?: unknown; work?: string; card?: string };
  assert.deepEqual([res.status, body.error], [status, error], JSON.stringify(body));
  return body;
};

const SITES = ["sc-domain:pair.example", "https://pair.example/", "sc-domain:kept-answers.example", "sc-domain:other.example", "sc-domain:actions.example", "sc-domain:windows.example"];
connectSites(...SITES);
afterEach(() => svc.setFanoutTestDeps(null));

describe("one lookup", () => {
  it("is paid for once when two requests for it overlap, and the second joins it", async () => {
    let open!: () => void;
    const calls = stub(new Promise<void>((r) => (open = r)));
    const [a, b] = [await order(), await order({ engines: ["perplexity", "chatgpt"] })];
    const both = Promise.all([svc.runFanout(a), svc.runFanout(b)]);
    await moment();
    open();
    const [first, second] = await both;
    assert.deepEqual(calls.sort(), ["chatgpt", "perplexity"], "each engine is paid for once, whatever order they were asked in");
    assert.equal(second.runId, first.runId);
    assert.deepEqual([first.joined, second.joined].filter(Boolean), [true], "only the second says that it joined");
    assert.equal((await store.listFanoutAnswers("once.example")).length, 2);
    assert.deepEqual(recordOf("once.example"), [], "its record is gone once it's all saved");
  });

  it("is paid for once from two windows and AI chat, through the real route", async () => {
    let open!: () => void;
    const calls = stub(new Promise<void>((r) => (open = r)));
    const q = await svc.quoteFanout(["chatgpt"], { market: MARKET });
    const body = { property: SITES[0], keyword: "pair of boots", engines: ["chatgpt"], approvedHigh: q.high, ...MARKET };
    const windows = [answerRoute.POST(post(body)), answerRoute.POST(post(body))];
    // AI chat buys it in-process, and names no property.
    const chat = svc.runFanout(await order({ scope: "pair.example", target: "pair.example", keyword: "pair of boots", engines: ["chatgpt"] }));
    await moment(150);
    open();
    const bodies = (await Promise.all((await Promise.all(windows)).map((r) => r.json()))) as { runId: string; joined?: boolean }[];
    const fromChat = await chat;
    assert.deepEqual(calls, ["chatgpt"]);
    assert.equal(new Set([...bodies.map((x) => x.runId), fromChat.runId]).size, 1);
    assert.equal([...bodies, fromChat].filter((x) => x.joined).length, 2);
  });

  it("never shares with one that differs in anything", async () => {
    let open!: () => void;
    const calls = stub(new Promise<void>((r) => (open = r)));
    const base = { scope: "diff.example", target: "diff.example", engines: ["chatgpt"] as never[], property: "sc-domain:diff.example" };
    const different = [
      {}, { keyword: "Best tents" }, { keyword: "best tents 2" }, { engines: ["perplexity"] }, { engines: ["chatgpt", "perplexity"] },
      { market: { ...MARKET, locationName: "Canada" } }, { market: { ...MARKET, languageCode: "fr" } }, { brand: "Diff Co" }, { target: "shop.diff.example" },
      { scope: "diff2.example" }, { property: "https://diff.example/" },
    ];
    const runs = [];
    for (const d of different) runs.push(svc.runFanout(await order({ ...base, ...d })));
    await moment();
    open();
    const done = await Promise.all(runs);
    assert.equal(new Set(done.map((r) => r.runId)).size, different.length);
    assert.ok(done.every((r) => !r.joined));
    assert.equal(calls.length, different.length + 1, "one for each, and two for the one with two engines");
  });

  it("opens a result from since the price card was shown, instead of paying for it again", async () => {
    const calls = stub();
    const q = await svc.quoteFanout(["chatgpt"], { market: MARKET });
    const card = async () => ((await (await answerRoute.GET(get(`property=${encodeURIComponent(SITES[5])}&engines=chatgpt`))).json()) as { card?: string }).card;
    const buy = async (token: string | undefined) => answerRoute.POST(post({ property: SITES[5], keyword: "two windows", engines: ["chatgpt"], approvedHigh: q.high, ...MARKET, card: token }));
    // Two windows show the price. One buys it, and it finishes. Then the other approves its card.
    const cards = [await card(), await card()];
    const first = (await (await buy(cards[0])).json()) as { runId: string };
    const second = (await (await buy(cards[1])).json()) as { runId: string; joined?: boolean };
    assert.deepEqual(calls, ["chatgpt"], "the second window didn't pay");
    assert.deepEqual([second.runId, second.joined], [first.runId, true]);
    // A new card is a new question, and its yes is for a new lookup.
    const fresh = (await (await buy(await card())).json()) as { runId: string; joined?: boolean };
    assert.notEqual(fresh.runId, first.runId);
    assert.equal(calls.length, 2);
    // After a restart, nobody can tell what has finished since an old card, so it's shown again.
    const before = await card();
    paid.forgetPaidMemory();
    const refused = (await (await buy(before)).json()) as { error: string; quote?: unknown; card?: string };
    assert.deepEqual([refused.error, !!refused.quote, refused.card], ["price_changed", true, await card()]);
    for (const bad of ["", "x", "x.1", `${(await card())!.split(".")[0]}.999`, `${(await card())!.split(".")[0]}.-1`]) assert.equal(((await (await buy(bad)).json()) as { error: string }).error, "price_changed", bad);
    // Even one from before anything had finished, when only the restart can tell them apart.
    paid.forgetPaidMemory();
    const early = await card();
    paid.forgetPaidMemory();
    const old = (await (await buy(early)).json()) as { error?: string };
    assert.equal(calls.length, 2);
    assert.equal(old.error, "price_changed");
  });

  it("is refused when its price question showed another AI model", async () => {
    const calls = stub();
    const request = await order({ scope: "model.example", target: "model.example", engines: ["google_predicted"] });
    await assert.rejects(svc.runFanout({ ...request, approved: { model: "Claude plan" } }), code("price_changed"));
    assert.deepEqual(calls, []);
    await svc.runFanout({ ...request, approved: { model: "OpenAI · gpt-4o-mini" } });
    assert.deepEqual(calls, ["ai"]);
  });
});

describe("a paid reply that can't be made into an answer", () => {
  it("is kept as it came, and isn't paid for again, until somebody discards it", async () => {
    const unreadable = { engines: ["chatgpt", "google_predicted"], keyword: "unreadable tents", property: SITES[3] };
    const calls = stub(undefined, { complete: async () => (calls.push("ai"), "Sorry, no list today."), chatgpt: async () => (calls.push("chatgpt"), { result: { result: scraper }, cost: 0.004 }) });
    const q = await svc.quoteFanout(unreadable.engines as never[], { market: MARKET });
    const buy = () => answerRoute.POST(post({ ...unreadable, approvedHigh: q.high, approvedAi: true, ...MARKET }));
    const got = (await (await buy()).json()) as { runId: string; failed: { engine: string }[]; unsaved: string[] };
    assert.deepEqual(calls.splice(0).sort(), ["ai", "chatgpt"]);
    assert.deepEqual([got.failed.map((f) => f.engine), got.unsaved], [["google_predicted"], []]);
    assert.equal(recordOf("other.example").length, 1, "its reply is kept");
    const held = async () => ((await (await answerRoute.GET(get(`held=1&property=${encodeURIComponent(SITES[3])}`))).json()) as { held: import("../held").HeldLookup[] }).held;
    paid.forgetPaidMemory();
    const [waiting] = await held();
    assert.deepEqual([waiting.state, waiting.saved, waiting.answers, waiting.unreadable], ["waiting", ["chatgpt"], [], [{ engine: "google_predicted", reply: "Sorry, no list today." }]]);
    await refusedWith(await buy(), 409, "waiting");
    // Saving has nothing to save, so it doesn't take the reply away.
    assert.equal((await answerRoute.POST(post({ property: SITES[3], action: "save", runId: got.runId }))).status, 200);
    assert.equal((await held())[0]?.unreadable[0]?.reply, "Sorry, no list today.");
    const asked = await refusedWith(await answerRoute.POST(post({ property: SITES[3], action: "discard", runId: got.runId })), 409, "not_confirmed");
    assert.deepEqual((asked.lose as { unreadable: string[] }).unreadable, ["google_predicted"]);
    assert.equal((await answerRoute.POST(post({ property: SITES[3], action: "discard", runId: got.runId, confirmed: true }))).status, 200);
    assert.deepEqual(await held(), []);
    assert.deepEqual(calls, [], "nothing was paid for again");
    assert.equal((await store.listFanoutAnswers("other.example")).filter((a) => a.keyword === "unreadable tents").length, 1, "and the answer that came back is still saved");
  });

  it("is kept when an engine's own reply breaks the app's code", async () => {
    const calls = stub(undefined, { llm: async () => (calls.push("llm"), { broken: true, sources: 5, answer: { not: "text" } }) as never });
    const request = await order({ scope: "breaks.example", target: "breaks.example", engines: ["perplexity"] });
    await svc.runFanout(request);
    assert.equal(calls.length, 1);
    const [name] = recordOf("breaks.example");
    assert.ok(name, "its reply is kept");
    assert.match(JSON.stringify(read(name)), /not.{1,8}text/);
    fs.rmSync(path.join(DIR, name));
  });
});

describe("when it can't be sure", () => {
  it("doesn't pay when it can't read or write its records", async () => {
    const calls = stub();
    const request = await order({ scope: "unsure.example", target: "unsure.example" });
    const aside = `${DIR}-aside`;
    if (fs.existsSync(DIR)) fs.renameSync(DIR, aside);
    // A file where the folder should be: it can't be listed or written, and that isn't "there are none".
    fs.writeFileSync(DIR, "");
    try {
      await assert.rejects(svc.runFanout(request), code("unsure"));
    } finally {
      fs.rmSync(DIR);
      if (fs.existsSync(aside)) fs.renameSync(aside, DIR);
    }
    assert.deepEqual(calls, []);
    // A folder that can be read but not written to.
    fs.mkdirSync(DIR, { recursive: true });
    fs.chmodSync(DIR, 0o500);
    try {
      await assert.rejects(svc.runFanout(request), code("unsure"));
    } finally {
      fs.chmodSync(DIR, 0o700);
    }
    assert.deepEqual(calls, [], "nothing was sent before its record was written");
    // One that can be written to but not listed: it could hold paid answers to this very lookup.
    fs.chmodSync(DIR, 0o300);
    try {
      const err = await svc.runFanout(request).then(() => null, (e: unknown) => e as Error);
      assert.deepEqual(calls, []);
      code("unsure")(err!);
    } finally {
      fs.chmodSync(DIR, 0o700);
    }
    // A record of the same lookup that can't be read may be for paid answers.
    const done = whileBroken("fanout_answers", () => svc.runFanout(request));
    assert.deepEqual((await done).unsaved, ["chatgpt", "perplexity"]);
    const [name] = recordOf("unsure.example");
    const saved = fs.readFileSync(path.join(DIR, name), "utf8");
    paid.forgetPaidMemory();
    calls.length = 0;
    fs.writeFileSync(path.join(DIR, name), saved.slice(0, 200));
    await assert.rejects(svc.runFanout(request), code("unsure"));
    assert.deepEqual(calls, []);
    assert.ok(fs.existsSync(path.join(DIR, name)), "and the record is left alone");
    fs.rmSync(path.join(DIR, name));
  });

  it("refuses new paid work when there's no room, and never drops a paid answer to make some", async () => {
    const calls = stub();
    const request = await order({ scope: "full.example", target: "full.example" });
    fs.mkdirSync(DIR, { recursive: true });
    const before = records();
    const fill = (n: number, text: string) => Array.from({ length: n }, (_, i) => {
      const name = path.join(DIR, `report.${"f".repeat(32)}.${String(i).padStart(8, "0")}-0000-4000-8000-000000000000.json`);
      fs.writeFileSync(name, text);
      return name;
    });
    for (const full of [() => fill(paid.MAX_WORKS - before.length, "{}"), () => fill(1, " ".repeat(paid.MAX_BYTES))]) {
      const made = full();
      try {
        const refused = await svc.runFanout(request).then(() => null, (err: unknown) => err as Error);
        assert.equal(calls.length, 0, "nothing was paid for that couldn't be kept");
        code("full")(refused!);
        assert.deepEqual(records().length, before.length + made.length, "every record is still there");
      } finally {
        for (const file of made) fs.rmSync(file);
      }
    }
    assert.deepEqual(calls, []);
  });

  it("doesn't pay when the site's settings can't be read: they decide its brand and market", async () => {
    const calls = stub();
    const q = await svc.quoteFanout(["chatgpt"], { market: MARKET });
    const res = await whileBroken("aivis_sets", () => answerRoute.POST(post({ property: SITES[2], keyword: "no settings", engines: ["chatgpt"], approvedHigh: q.high, ...MARKET })));
    assert.notEqual(res.status, 200);
    assert.deepEqual(calls, []);
    // AI chat reads them in-process.
    await whileBroken("aivis_sets", () => assert.rejects(analyze.siteRows("kept-answers.example", "kept-answers.example")));
  });
});

describe("answers that couldn't be saved", () => {
  const PROPERTY = SITES[2];
  const body = async (over: Record<string, unknown> = {}) => ({ property: PROPERTY, keyword: "kept tents", engines: ["perplexity"], approvedHigh: (await svc.quoteFanout(["perplexity"], { market: MARKET })).high, ...MARKET, ...over });
  const held = async (property = PROPERTY) => ((await (await answerRoute.GET(get(`held=1&property=${encodeURIComponent(property)}`))).json()) as { held: { runId: string; state: string; answers: { engine: string; text: string }[]; onDisk: boolean }[] }).held;
  const buyUnsaved = async (over: Record<string, unknown> = {}) => {
    const request = await body(over);
    return whileBroken("fanout_answers", async () => (await (await answerRoute.POST(post(request))).json()) as { runId: string; unsaved: string[] });
  };
  const times = async () => ((await db.query<{ times: number }>("SELECT times FROM fanout_queries WHERE scope='kept-answers.example' AND qkey='tent reviews'")).rows[0] ?? { times: 0 }).times;

  it("are kept on disk after a restart, refuse the same lookup, and are saved once, free", async () => {
    const calls = stub();
    const bought = await buyUnsaved();
    assert.deepEqual(bought.unsaved, ["perplexity"]);
    assert.deepEqual(calls, ["perplexity"]);
    paid.forgetPaidMemory();
    const same = await answerRoute.POST(post(await body()));
    assert.deepEqual(calls, ["perplexity"], "the same lookup wasn't paid for again");
    await refusedWith(same, 409, "waiting");
    const [kept] = await held();
    assert.deepEqual([kept.runId, kept.state, kept.answers.map((a) => a.text), kept.onDisk], [bought.runId, "waiting", ["An answer."], true]);

    // Saving fails again: it stays.
    const again = await whileBroken("fanout_answers", async () => (await (await answerRoute.POST(post({ property: PROPERTY, action: "save", runId: kept.runId }))).json()) as { saved: string[]; left: string[] });
    assert.deepEqual([again.saved, again.left, (await held()).length], [[], ["perplexity"], 1]);

    // Two requests to save it arrive together. Its record is put back afterwards, as if the app had
    // stopped before it was removed, so this save's outcome is unknown.
    const [name] = recordOf("kept-answers.example");
    const record = fs.readFileSync(path.join(DIR, name));
    const two = await Promise.all([1, 2].map(() => answerRoute.POST(post({ property: PROPERTY, action: "save", runId: kept.runId }))));
    assert.deepEqual(two.map((r) => r.status), [200, 200]);
    assert.deepEqual(await held(), []);
    assert.equal(await times(), 1);
    // More sources than a search remembers come in between.
    for (let i = 0; i < 25; i += 1) await store.recordHits("kept-answers.example", [{ query: "tent reviews", engine: "perplexity", keyword: "kept tents", brand: "absent" }], `other-${i}`);
    fs.writeFileSync(path.join(DIR, name), record);
    paid.forgetPaidMemory();
    const unsure = await answerRoute.POST(post({ property: PROPERTY, action: "save", runId: kept.runId }));
    assert.deepEqual([unsure.status, ((await unsure.json()) as { saved: string[] }).saved], [200, ["perplexity"]]);
    assert.equal((await store.listFanoutAnswers("kept-answers.example")).length, 1, "one answer, however often it's saved");
    assert.equal(await times(), 26, "and its searches are counted once");
    const runs = await db.query("SELECT 1 FROM fanout_runs WHERE id=$1", [kept.runId]);
    assert.equal(runs.rows.length, 1, "it's one of the keyword's saved lookups");
    assert.deepEqual([calls, await held()], [["perplexity"], []], "saving never paid for anything");
  });

  it("can only be seen, saved or discarded by the property that bought them", async () => {
    const calls = stub();
    const bought = await buyUnsaved({ keyword: "only mine", property: SITES[0] });
    const full = await body({ keyword: "only mine", property: SITES[3], action: "save", runId: bought.runId });
    const foreign = await answerRoute.POST(post(full));
    assert.deepEqual(calls, ["perplexity"], "saving never pays, even with everything a lookup needs");
    assert.equal(foreign.status, 404);
    const [name] = recordOf("pair.example");
    const before = fs.readFileSync(path.join(DIR, name), "utf8");
    // The second one is the same site's other property, in the same Brain.
    for (const property of [SITES[3], SITES[1]]) {
      assert.ok(!(await held(property)).some((h) => h.runId === bought.runId), property);
      for (const action of ["save", "discard"]) await refusedWith(await answerRoute.POST(post({ property, action, runId: bought.runId, confirmed: true })), 404, "unknown_work");
    }
    for (const runId of ["", "x", "../../x", `${bought.runId}x`, "00000000-0000-4000-8000-000000000000"]) await refusedWith(await answerRoute.POST(post({ property: SITES[0], action: "discard", runId, confirmed: true })), 404, "unknown_work");
    assert.equal(fs.readFileSync(path.join(DIR, name), "utf8"), before, "nothing changed");
    assert.equal((await held(SITES[0])).length, 1);

    // Discarding says what would be lost first, and only a yes does it.
    const asked = await refusedWith(await answerRoute.POST(post({ property: SITES[0], action: "discard", runId: bought.runId })), 409, "not_confirmed");
    assert.deepEqual(asked.lose, { answers: ["perplexity"], unreadable: [], cutOff: [], cost: 0.02 });
    assert.equal((await held(SITES[0])).length, 1);
    assert.equal((await answerRoute.POST(post({ property: SITES[0], action: "discard", runId: bought.runId, confirmed: true }))).status, 200);
    assert.deepEqual([(await held(SITES[0])).length, fs.existsSync(path.join(DIR, name))], [0, false]);
    assert.deepEqual(calls, ["perplexity"]);
  });

  it("are never touched by a request for a site that's lost, unknown or can't be checked", async () => {
    const calls = stub();
    const bought = await buyUnsaved({ keyword: "never dropped" });
    assert.equal(recordOf("kept-answers.example").length, 1, "the paid answer is kept");
    const [name] = recordOf("kept-answers.example");
    const before = fs.readFileSync(path.join(DIR, name), "utf8");
    for (const action of [undefined, "save", "discard"]) {
      const request = async (property: unknown) => answerRoute.POST(post({ ...(await body({ keyword: "someone else's" })), property, action, runId: bought.runId, confirmed: true }));
      await refusedWith(await request(undefined), 400, "no_property");
      await refusedWith(await request("sc-domain:lost.example"), 404, "unknown_property");
      await refusedWith(await request(["sc-domain:kept-answers.example"]), 404, "unknown_property");
      await whileUnchecked(async () => refusedWith(await request(PROPERTY), 503, "sites_unavailable"));
    }
    assert.equal(fs.readFileSync(path.join(DIR, name), "utf8"), before);
    assert.equal((await held()).length, 1, "they're still there when the sites can be checked again");
    assert.deepEqual(calls, ["perplexity"], "and nothing was paid");
    assert.equal((await answerRoute.POST(post({ property: PROPERTY, action: "save", runId: bought.runId }))).status, 200);
  });

  it("can't lead to a payment: an action that isn't known is refused first", async () => {
    const calls = stub();
    for (const action of ["SAVE", "buy", "", null, 0, {}, "save "]) await refusedWith(await answerRoute.POST(post({ ...(await body({ property: SITES[4] })), action })), 400, "unknown_action");
    assert.deepEqual(calls, []);
  });
});

/* ───────────────────────────── the analysis ───────────────────────────── */

const AI = { ready: true, label: "OpenAI · gpt-4o-mini" };
const idea = (title: string, queries: number[]) => ({ title, type: "article", page: null, queries, why: "Because.", priority: "high" });
const ideas = (...list: ReturnType<typeof idea>[]) => JSON.stringify({ opportunities: list });
/** A site whose weak queries need two batches and a merge: three AI calls. */
async function site(scope: string, count = 70) {
  const rows = Array.from({ length: count }, (_, i) => `${scope.split(".")[0]} topic ${String(i).padStart(3, "0")}`);
  await store.recordHits(scope, rows.map((query, i) => ({ query, engine: "chatgpt" as const, keyword: `kw ${i}`, brand: "absent" as const })), "s");
  await store.saveAnalysis(scope, "coverage", { id: store.newId(), createdAt: new Date().toISOString(), property: `sc-domain:${scope}`, kbPages: 3, rows: rows.map((query) => ({ key: query, query, level: "none", url: null, heading: null, score: 0, matched: 0, terms: 3, passage: null })), counts: { covered: 0, weak: 0, none: count }, skipped: 0 } as never);
  return { scope, site: scope, property: `sc-domain:${scope}` };
}
/** What the price question says the whole analysis is. */
const oppsTokens = async (scope: string) => planTokens((await analyze.opportunityPlan(scope)).plan, scope);
const owner = (s: { scope: string; site: string; property: string }) => ({ scope: s.scope, property: s.property, target: s.site });
/** Answers each AI call in turn, and keeps what was sent. */
function model(...replies: (string | Error)[]) {
  const sent: string[] = [];
  return {
    sent,
    complete: async (messages: { content: unknown }[]) => {
      sent.push(messages.map((m) => String(m.content)).join("\n"));
      const reply = replies[sent.length - 1] ?? new Error(`no reply ${sent.length}`);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

describe("one analysis", () => {
  it("is refused when its price question showed another AI model, or a smaller size", async () => {
    const s = await site("approved.example");
    const { sent, complete } = model(ideas(idea("One", [1])), new Error("chat 500: down"));
    const tokens = (await oppsTokens(s.scope));
    for (const approved of [{ model: "Claude plan", tokens }, { model: AI.label, tokens: tokens - 1 }, { model: AI.label, tokens: 0 }]) {
      await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 3, approved, ai: AI, complete }), code("price_changed"));
    }
    assert.equal(sent.length, 0);
    await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 3, approved: { model: AI.label, tokens }, ai: AI, complete }), code("ai_failed"));
    assert.equal(sent.length, 2);
    // So is finishing it.
    const [held] = analyze.heldAnalyses(owner(s));
    const rest = model(ideas(idea("Two", [1])), '{"opportunities":[]}');
    for (const approved of [{ model: "Claude plan", tokens: held.tokens }, { model: AI.label, tokens: held.tokens - 1 }]) {
      await assert.rejects(analyze.finishOpportunities(owner(s), held.id, { approvedCalls: 2, approved, ai: AI, complete: rest.complete }), code("price_changed"));
    }
    assert.equal(rest.sent.length, 0);
    await analyze.finishOpportunities(owner(s), held.id, { approvedCalls: 2, approved: { model: AI.label, tokens: held.tokens }, ai: AI, complete: rest.complete });
    assert.equal(rest.sent.length, 2);
  });

  it("is paid for once when two requests for it overlap", async () => {
    const s = await site("pairs.example");
    let calls = 0;
    const complete = async (messages: { content: unknown }[]) => {
      calls += 1;
      await moment(80);
      return String(messages[0].content).includes("Merge duplicates") ? '{"opportunities":[]}' : ideas(idea("An idea", [1]));
    };
    const [a, b] = await Promise.all([1, 2].map(() => analyze.runOpportunities({ ...s, approvedCalls: 3, ai: AI, complete })));
    assert.equal(calls, 3, "two batches and a merge, once");
    assert.equal(a.id, b.id);
    assert.deepEqual([a.joined, b.joined].filter(Boolean), [true]);
    assert.equal((await db.query("SELECT 1 FROM fanout_analyses WHERE scope=$1 AND kind='opportunities'", [s.scope])).rows.length, 1);
  });

  it("keeps each part it paid for when it stops, and finishing pays only for what's missing", async () => {
    const s = await site("parts.example");
    const first = model(ideas(idea("From part one", [1, 2])), new Error("chat 500: down"));
    await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 3, ai: AI, complete: first.complete }), code("ai_failed"));
    assert.equal(first.sent.length, 2, "it stops at the first problem");
    paid.forgetPaidMemory();
    // Paying for the whole analysis again is refused: part of it is already paid for.
    const again = model(ideas(idea("X", [1])));
    const whole = await analyze.runOpportunities({ ...s, approvedCalls: 3, ai: AI, complete: again.complete }).then(() => null, (err: unknown) => err as Error);
    assert.equal(again.sent.length, 0, "the part that's paid for isn't paid for again");
    code("waiting")(whole!);
    const [held] = analyze.heldAnalyses(owner(s));
    assert.deepEqual([held.state, held.made, held.calls, held.missing, held.cutOff, held.onDisk], ["waiting", 1, 2, { queries: 10, merged: false }, 0, true]);
    assert.deepEqual(held.opportunities.map((o) => o.title), ["From part one"]);
    assert.ok(held.tokens > 2 * held.maxOut, `two calls: ${held.tokens}`);

    // So is finishing it at any other number of calls.
    for (const approvedCalls of [0, 1, 3, Number.NaN]) await assert.rejects(analyze.finishOpportunities(owner(s), held.id, { approvedCalls, ai: AI, complete: again.complete }), code("price_changed"));
    assert.equal(again.sent.length, 0);

    const rest = model(ideas(idea("From part two", [3])), '{"opportunities":[{"title":"Both","type":"article","page":null,"from":["C1","C2"],"why":"w","priority":"high"}]}');
    const [one, two] = await Promise.all([1, 2].map(() => analyze.finishOpportunities(owner(s), held.id, { approvedCalls: 2, ai: AI, complete: rest.complete })));
    assert.equal(rest.sent.length, 2, "only the second batch and the merge, even when it's asked twice at once");
    assert.ok(!rest.sent[0].includes("parts topic 000") && rest.sent[0].includes("parts topic 065"), "the first batch wasn't sent again");
    assert.equal(one.id, two.id);
    assert.deepEqual([one.opportunities.map((o) => [o.title, o.queries.length]), one.calls, one.missing], [[["Both", 3]], 3, undefined]);
    assert.equal((await store.latestOpportunities(s.scope))!.id, held.id);
    assert.deepEqual(analyze.heldAnalyses(owner(s)), []);
  });

  it("keeps the whole ideas of a cut-off answer, and only its other queries are asked for again", async () => {
    const s = await site("cut.example", 12);
    const whole = ideas(idea("One", [1, 2]), idea("Two", [3]), idea("Cut off here", [4, 5]));
    const cut = model(whole.slice(0, whole.indexOf("Cut off here") + 6));
    await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 1, ai: AI, complete: cut.complete }), /cut off\. What it found is kept, but 9 queries are missing/);
    const [held] = analyze.heldAnalyses(owner(s));
    assert.deepEqual([held.opportunities.map((o) => o.title), held.calls, held.missing], [["One", "Two"], 2, { queries: 9, merged: false }], "a batch for the rest, and a merge");
    const rest = model(ideas(idea("Three", [1])), "no merge");
    const done = await analyze.finishOpportunities(owner(s), held.id, { approvedCalls: 2, ai: AI, complete: rest.complete });
    for (const n of ["000", "001", "002"]) assert.ok(!rest.sent[0].includes(`cut topic ${n}`), n);
    for (const n of ["003", "011"]) assert.ok(rest.sent[0].includes(`cut topic ${n}`), n);
    assert.deepEqual(done.opportunities.map((o) => [o.title, o.queries]).sort(), [["One", ["cut topic 000", "cut topic 001"]], ["Three", ["cut topic 003"]], ["Two", ["cut topic 002"]]], "a merge that can't be used leaves the lists as they are");
    // However often the rest is cut off too, never more calls are made than were approved.
    const t = await site("cuts.example", 12);
    const start = model(whole.slice(0, whole.indexOf("Cut off here")));
    await assert.rejects(analyze.runOpportunities({ ...t, approvedCalls: 1, ai: AI, complete: start.complete }), code("ai_failed"));
    const more = model(whole.slice(0, whole.indexOf("Two")), ideas(idea("X", [1])), ideas(idea("Y", [1])));
    await assert.rejects(analyze.finishOpportunities(owner(t), analyze.heldAnalyses(owner(t))[0].id, { approvedCalls: 2, ai: AI, complete: more.complete }), /cut off/);
    assert.equal(more.sent.length, 1);
    assert.deepEqual(analyze.heldAnalyses(owner(t))[0].opportunities.map((o) => o.title), ["One", "Two", "One"]);
  });

  it("can keep what it has, marked with what's missing, free and once; an answer that's no list is kept to copy", async () => {
    const s = await site("keeps.example");
    const m = model(ideas(idea("Keep me", [1])), "Sorry, I can't.");
    await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 3, ai: AI, complete: m.complete }), /part 2 of 2 was not the list/);
    const again = model(ideas(idea("X", [1])));
    await analyze.runOpportunities({ ...s, approvedCalls: 3, ai: AI, complete: again.complete }).catch(() => undefined);
    assert.equal(again.sent.length, 0, "the part that's paid for isn't paid for again");
    const [held] = analyze.heldAnalyses(owner(s));
    assert.deepEqual(held.unusable, ["Sorry, I can't."]);
    const name = recordOf(s.scope)[0];
    const record = fs.readFileSync(path.join(DIR, name));
    await whileBroken("fanout_analyses", () => assert.rejects(analyze.keepOpportunities(owner(s), held.id), code("unsaved")));
    assert.equal(analyze.heldAnalyses(owner(s)).length, 1, "it's still there when it couldn't be saved");
    const [a, b] = await Promise.all([1, 2].map(() => analyze.keepOpportunities(owner(s), held.id)));
    assert.deepEqual([a.id, b.id, a.missing], [held.id, held.id, { queries: 10, merged: false }]);
    fs.writeFileSync(path.join(DIR, name), record);
    paid.forgetPaidMemory();
    await analyze.keepOpportunities(owner(s), held.id);
    assert.equal((await db.query("SELECT 1 FROM fanout_analyses WHERE scope=$1 AND kind='opportunities'", [s.scope])).rows.length, 1, "kept once, even when the first time's outcome was unknown");
    assert.equal(m.sent.length, 2);
    await assert.rejects(analyze.keepOpportunities({ ...owner(s), property: "https://keeps.example/" }, held.id), code("unknown_work"));
  });

  it("is never made for General, or from another site's coverage", async () => {
    const calls = stub();
    // General has weak queries to analyze, and no site is picked.
    const general = await site("general-data.example", 3);
    await db.query("UPDATE fanout_queries SET scope='' WHERE scope=$1", [general.scope]);
    await db.query("UPDATE fanout_analyses SET scope='' WHERE scope=$1", [general.scope]);
    for (const action of ["analyze", "finish", "coverage", "keep", "discard"]) {
      for (const property of [undefined, null, "", "  "]) await refusedWith(await oppsRoute.POST(post({ property, action, approvedCalls: 1, id: "x", confirmed: true })), 400, "no_property");
      await refusedWith(await oppsRoute.POST(post({ property: "sc-domain:lost.example", action, approvedCalls: 1 })), 404, "unknown_property");
      await whileUnchecked(async () => refusedWith(await oppsRoute.POST(post({ property: SITES[0], action, approvedCalls: 1 })), 503, "sites_unavailable"));
    }
    // Searching for a site the account lost saves nothing under its name.
    const { brainScopeOf } = await import("@/lib/brain/scope");
    assert.deepEqual((await db.query("SELECT id FROM fanout_analyses WHERE scope = $1", [brainScopeOf("sc-domain:lost.example")])).rows, []);
    await assert.rejects(analyze.runOpportunities({ scope: "", site: "", approvedCalls: 1, ai: AI, complete: async () => (calls.push("ai"), "{}") }), code("no_property"));
    assert.equal(calls.length, 0);

    // Before this was fixed, a run with no usable site was saved here with another site's pages.
    const s = await site("wrong-pages.example", 3);
    const wrong = { ...(await store.latestCoverage(s.scope))!, id: store.newId(), createdAt: new Date(Date.now() + 1000).toISOString(), property: "sc-domain:first-site.example" };
    await store.saveAnalysis(s.scope, "coverage", wrong);
    await store.saveAnalysis(s.scope, "opportunities", { id: store.newId(), createdAt: new Date().toISOString(), coverageId: wrong.id, model: "m", calls: 1, queries: 3, skipped: 0, opportunities: [] });
    // Another site's pages aren't in the plan the price question shows, or the rows the pages and AI chat read.
    assert.equal((await analyze.opportunityPlan(s.scope)).plan.calls, 0, "nothing to send the AI");
    assert.equal((await analyze.queryRows(s.scope, new Set())).coverage, null, "no coverage shown");
    assert.deepEqual([await store.latestCoverage(s.scope), await store.latestOpportunities(s.scope)], [null, null]);
    await assert.rejects(analyze.runOpportunities({ ...s, approvedCalls: 1, ai: AI, complete: async () => (calls.push("ai"), "{}") }), code("no_coverage"));
    assert.deepEqual([calls, await analyze.kbOf(null)], [[], { property: null, pages: 0 }], "no site is no knowledge base, never the first one's");
    // A result from its own pages is used, once it's the newest again.
    await store.saveAnalysis(s.scope, "coverage", { ...wrong, id: store.newId(), createdAt: new Date(Date.now() + 2000).toISOString(), property: s.property });
    assert.ok((await analyze.opportunityPlan(s.scope)).plan.calls >= 1, "its own pages can be analyzed");
    assert.equal((await analyze.queryRows(s.scope, new Set())).coverage?.property, s.property);
  });
});
