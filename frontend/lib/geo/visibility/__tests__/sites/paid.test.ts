// Nothing is saved or paid for a site the account lost or never had, or while its sites can't be
// checked. Each paid action is first shown to pay for a site the account has, so paying nothing for the
// others means something. Collecting what's already paid for, stopping a run, and reading what's saved
// go on working.
//
// Names start with what they show. "refuses" fails on the code before the fix (proof.test.ts). "also" is
// refused by a check of the route's own too, so it doesn't.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { db } from "../setup";
import { FakeDfs, defaultScenario } from "../fakeDfs";
import { header } from "./cookies";
import { brainScopeOf } from "@/lib/brain/scope";
import * as answer from "@/app/api/geo/query-fan-out/answer/route";
import * as compareGrounding from "@/app/api/geo/query-fan-out/grounding/compare/route";
import * as compare from "@/app/api/geo/ai-visibility/compare/route";
import * as estimate from "@/app/api/geo/ai-visibility/track/estimate/route";
import * as fanout from "@/app/api/geo/query-fan-out/route";
import * as keywords from "@/app/api/geo/ai-visibility/track/keywords/route";
import * as mentions from "@/app/api/geo/ai-visibility/mentions/route";
import * as opportunities from "@/app/api/geo/query-fan-out/opportunities/route";
import * as report from "@/app/api/geo/ai-visibility/route";
import * as runs from "@/app/api/geo/ai-visibility/track/runs/route";
import * as run from "@/app/api/geo/ai-visibility/track/runs/[id]/route";
import * as track from "@/app/api/geo/ai-visibility/track/route";
import { fanoutContext } from "@/lib/geo/fanout/http";
import { trackContext } from "@/lib/geo/visibility/http";

const runner = await import("../../runner");
const service = await import("../../service");
const store = await import("../../store");
const { planMentions } = await import("../../../mentions/plan");

const MINE = "sc-domain:mine.example";
const LOST = "sc-domain:lost.example";
const RIVAL = "rival.example";

const ORIGIN = "http://127.0.0.1:7171";
const get = (path: string, query: Record<string, string> = {}) => new NextRequest(`${ORIGIN}${path}?${new URLSearchParams(query)}`);
const post = (path: string, body: object) =>
  new NextRequest(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, host: "127.0.0.1:7171", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });

describe("the site AI Visibility, Mentions and Query Fan-Out pay for", () => {
  const account = { sites: [MINE] as string[], unchecked: false };
  /** Every paid call to DataForSEO or an AI. Its balance and lists are free. */
  let paid: string[] = [];
  let fake: FakeDfs;
  const calls = () => paid.length + fake.posts.length;
  /** Database queries that fail. */
  let broken: RegExp | null = null;
  const query = db.query;

  before(() => {
    db.query = ((text: string, params?: unknown[]) => (broken?.test(text) ? Promise.reject(new Error(`SECRET ${text}`)) : query.call(db, text, params))) as typeof db.query;
    process.env.DATAFORSEO_USERNAME = "made-up";
    process.env.DATAFORSEO_PASSWORD = "made-up";
    Object.defineProperty(globalThis, "__rnGscPropertyList", {
      configurable: true,
      get: () => ({ at: Date.now(), result: { properties: account.sites.map((siteUrl) => ({ siteUrl })), connected: true, ...(account.unchecked ? { unchecked: true } : {}) } }),
      set: () => undefined,
    });
    // Never put back: this process runs nothing else, and late work must not reach the real network.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input).replace("https://api.dataforseo.com/v3", "");
      if (url === "/appendix/user_data") return Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: 100 } }] }] });
      if (/\/(languages|locations|locations_and_languages|llm_models|models)(\/|$|\?)/.test(url)) return Response.json({ status_code: 20000, tasks: [{ status_code: 20000, result: [] }] });
      paid.push(url);
      return Response.json({ status_code: 20000, status_message: "Ok.", cost: 0.01, tasks: [{ status_code: 20000, status_message: "Ok.", cost: 0.01, result: [{ total_count: 5, items_count: 0, items: [] }] }] });
    }) as typeof fetch;
  });
  after(() => {
    // A test that fails can leave a run looking for its answers for good, and the process would never end.
    for (const a of apps) a.closed = true;
    db.query = query;
    runner.setRunnerTestDeps(null);
    delete process.env.DATAFORSEO_USERNAME;
    delete process.env.DATAFORSEO_PASSWORD;
  });
  beforeEach(() => {
    Object.assign(account, { sites: [MINE], unchecked: false });
    header.selected = null;
    broken = null;
    useDfs(new FakeDfs(defaultScenario));
    paid = [];
  });

  /** The app while it runs. Once it's closed, its loops stop at their next pause for good. */
  interface App {
    closed: boolean;
    stopped: boolean;
  }
  let app: App = { closed: false, stopped: false };
  const apps: App[] = [];
  const useDfs = (next: FakeDfs) => {
    fake = next;
    const mine: App = { closed: false, stopped: false };
    app = mine;
    apps.push(mine);
    const sleep = () => {
      if (!mine.closed) return new Promise<void>((r) => setImmediate(r));
      mine.stopped = true;
      return new Promise<void>(() => undefined);
    };
    runner.setRunnerTestDeps({ transport: next, languages: async () => null, sleep, pollMs: { standard: 1, priority: 1 } });
  };
  /** Closes the app and opens it again: nothing is left but what was saved. Never only clear its jobs: a loop still running would go on collecting. */
  async function restart() {
    const closing = app;
    closing.closed = true;
    await until("the closed app's loop stops", async () => closing.stopped);
    runner.forgetJobsForTest();
    useDfs(fake);
  }
  async function until(what: string, happened: () => Promise<boolean>) {
    for (let i = 0; i < 4000; i++) {
      if (await happened()) return;
      await new Promise((r) => setTimeout(r, 2));
    }
    assert.fail(`never happened: ${what}`);
  }

  /** A competitor's keywords, saved for this site while the account had it. */
  async function savedSet(site: string, target = RIVAL) {
    const set = await service.setFor(brainScopeOf(site), target, false);
    await service.addPasted(set, "waterproof boots\nhiking socks");
    return (await store.getSetById(set.id))!;
  }
  async function startedRun(site: string, target: string) {
    const set = await savedSet(site, target);
    const plan = await runner.planRun(
      { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: ["ai_mode"], queue: "standard", languageCode: "en" },
      { languages: async () => null },
    );
    return runner.startRun({ set, plan, platforms: ["ai_mode"], queue: "standard", locationName: "United States", languageCode: "en", kind: "all" });
  }
  let n = 0;
  /** A run whose checks haven't been sent or paid for. Continue would send them. */
  async function pausedRun(site: string): Promise<string> {
    const refusing = new FakeDfs(defaultScenario);
    refusing.post = async () => {
      throw new Error("dataforseo 401: login refused");
    };
    useDfs(refusing);
    const id = await startedRun(site, `paused-${++n}.example`);
    await until("it pauses", async () => (await store.getRun(id))?.status === "paused" && !runner.getAivisJob(id)?.driving);
    useDfs(new FakeDfs(defaultScenario));
    return id;
  }

  const CHECK = { target: RIVAL, platforms: ["ai_mode"], queue: "standard", selection: { mode: "all", top: 100 }, kind: "all", recheck: true };
  /** What the cost card shows for this site, as the page gets it. */
  async function price(): Promise<number> {
    await savedSet(MINE);
    const res = await estimate.POST(post("/x", { ...CHECK, property: MINE }));
    assert.equal(res.status, 200, await res.clone().text());
    return ((await res.json()) as { chosen: { estimate: { total: number } } }).chosen.estimate.total;
  }
  const MENTIONS = { brand: "Rival", rows: 100 as const, platforms: ["chat_gpt" as const], locationName: "United States", languageCode: "en", brands: false, history: false };

  interface Action {
    /** Sets up this site's saved work first, and returns the request. */
    prepare: (site: string) => Promise<(property?: string) => Promise<Response>>;
    /** With no site at all, it works and is General's (a typed domain, as before). */
    general?: boolean;
  }
  const PAID: Record<string, Action> = {
    "counting a competitor's keywords": {
      prepare: async () => (property) => keywords.POST(post("/x", { property, target: RIVAL, action: "labs_count", approvedCost: service.LABS_COUNT_COST })),
    },
    "checking a competitor's keywords": {
      prepare: async (site) => {
        const approvedTotal = await price();
        await savedSet(site);
        return (property) => runs.POST(post("/x", { ...CHECK, property, approvedTotal }));
      },
    },
    "continuing a paused run": {
      prepare: async (site) => {
        const id = await pausedRun(site);
        const approvedRemaining = (await runner.remainingPrice(id)).total;
        return (property) =>
          run.POST(
            new NextRequest(`${ORIGIN}/x?${new URLSearchParams(property ? { property } : {})}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "continue", approvedRemaining }) }),
            { params: Promise.resolve({ id }) },
          );
      },
    },
    "getting every mention of a competitor": {
      prepare: async () => (property) => mentions.POST(post("/x", { ...MENTIONS, property, target: RIVAL, approved: planMentions({ ...MENTIONS, domain: RIVAL }).total })),
    },
    "an AI Visibility report": { general: true, prepare: async () => (property) => report.POST(post("/x", { property, domain: RIVAL })) },
    "comparing with competitors": { general: true, prepare: async () => (property) => compare.POST(post("/x", { property, you: "mine.example", competitors: [RIVAL] })) },
    "asking ChatGPT for its fan-out": {
      prepare: async () => {
        const quote = (await (await answer.GET(get("/x", { property: MINE, engines: "chatgpt", keyword: "boots", locationName: "United States", languageCode: "en" }))).json()) as { quote: { high: number } };
        return (property) => answer.POST(post("/x", { property, keyword: "boots", engines: ["chatgpt"], locationName: "United States", languageCode: "en", approvedHigh: quote.quote.high }));
      },
    },
  };
  /** Everything saved that these could change. */
  const saved = async () =>
    JSON.stringify(
      await Promise.all(
        ["aivis_sets", "aivis_runs"].map(async (table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]),
      ),
    );

  async function refused(res: Response, status: number, error: string) {
    const json = (await res.clone().json()) as { error?: string; message?: string };
    assert.deepEqual([res.status, json.error], [status, error], await res.text());
    assert.match(String(json.message), /\w+ \w+/, "with words for the user");
  }

  for (const [name, { prepare, general }] of Object.entries(PAID)) {
    it(`keeps | ${name} | pays for a site the account has`, async () => {
      const send = await prepare(MINE);
      const before = calls();
      const res = await send(MINE);
      assert.ok(res.status === 200 || res.status === 502, `${res.status} ${await res.clone().text()}`);
      await until("it pays", async () => calls() > before);
    });

    for (const [what, site, setUp, status, error] of [
      ["a site the account lost", LOST, () => undefined, 404, "unknown_property"],
      ["a site spelled differently", "SC-DOMAIN:MINE.EXAMPLE", () => undefined, 404, "unknown_property"],
      ["its site when the sites can't be checked", MINE, () => void (account.unchecked = true), 503, "sites_unavailable"],
    ] as const) {
      it(`refuses | ${name} | ${what}: nothing is saved or paid for`, async () => {
        const send = await prepare(site);
        const [before, was] = [calls(), await saved()];
        setUp();
        await refused(await send(site), status, error);
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(calls() - before, 0, "paid calls");
        assert.equal(await saved(), was);
      });
    }

    it(`${name === "asking ChatGPT for its fan-out" ? "also" : "refuses"} | ${name} | the selected site (the cookie), when the account lost it`, async () => {
      const send = await prepare(LOST);
      const before = calls();
      header.selected = LOST;
      const res = await send(undefined);
      assert.ok(res.status === 400 || res.status === 404, `${res.status} ${await res.clone().text()}`);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(calls() - before, 0, "paid calls");
    });

    if (general) {
      it(`keeps | ${name} | a typed domain with no site selected`, async () => {
        const send = await prepare(MINE);
        const before = calls();
        assert.notEqual((await send(undefined)).status, 400);
        assert.ok(calls() > before);
      });
    } else if (name === "asking ChatGPT for its fan-out") {
      it(`keeps | ${name} | refusing with no site at all`, async () => {
        const send = await prepare(MINE);
        const before = calls();
        await refused(await send(undefined), 400, "no_property");
        assert.equal(calls() - before, 0, "paid calls");
      });
    } else {
      it(`refuses | ${name} | with no site named, even with one selected in another tab`, async () => {
        const send = await prepare(MINE);
        const before = calls();
        header.selected = MINE;
        await refused(await send(undefined), 400, "no_property");
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(calls() - before, 0, "paid calls");
      });
    }
  }

  /* ── changes and AI steps that a lost site must not reach ── */

  const CHANGES: Record<string, (property: string) => Promise<Response>> = {
    "pasting keywords": (property) => keywords.POST(post("/x", { property, action: "paste", text: "one keyword" })),
    "removing a competitor's keywords": (property) => keywords.POST(post("/x", { property, target: RIVAL, action: "delete_set" })),
    "pricing a check": (property) => estimate.POST(post("/x", { ...CHECK, property })),
    "tracking fan-out searches": (property) => fanout.POST(post("/x", { property, action: "track", queries: ["q"] })),
    "searching the Knowledge Base": (property) => opportunities.POST(post("/x", { property, action: "coverage" })),
    "analysing with AI": (property) => opportunities.POST(post("/x", { property, action: "analyze", approvedCalls: 1 })),
    "writing a comparison with AI": (property) => compareGrounding.POST(post("/x", { property, action: "report", id: "any", approved: true })),
  };
  for (const [name, change] of Object.entries(CHANGES)) {
    it(`refuses | ${name} | a site the account lost, or can't be checked`, async () => {
      await savedSet(LOST);
      const was = await saved();
      await refused(await change(LOST), 404, "unknown_property");
      account.unchecked = true;
      await refused(await change(MINE), 503, "sites_unavailable");
      assert.deepEqual([calls(), await saved()], [0, was]);
    });
  }

  it("refuses | the default | code that doesn't say what it's for can't use a site that can't be checked", async () => {
    account.unchecked = true;
    const unavailable = (err: Error) => err.name === "SiteRefused" && err.message === "sites_unavailable";
    await assert.rejects(trackContext({ property: MINE }), unavailable);
    await assert.rejects(fanoutContext(MINE), unavailable);
    header.selected = MINE;
    await assert.rejects(trackContext({}), unavailable);
    const read = await trackContext({ property: MINE }, { change: false });
    assert.deepEqual([read.property, read.scope], [null, brainScopeOf(MINE)], "only a read can still show what's saved");
  });

  /* ── a failed lookup never means nothing is saved ── */

  async function unreadable(res: Response) {
    const text = await res.clone().text();
    await refused(res, 503, "db_unavailable");
    assert.ok(!text.includes("SECRET"), "never the database's own words");
  }
  for (const [name, what, query] of [
    ["counting a competitor's keywords", "its keyword set", /FROM aivis_sets WHERE scope=\$1 AND target/],
    ["checking a competitor's keywords", "its keyword set", /FROM aivis_sets WHERE scope=\$1 AND target/],
    ["asking ChatGPT for its fan-out", "its keyword set", /FROM aivis_sets WHERE scope=\$1 AND target/],
    ["checking a competitor's keywords", "which answers are already back", /SET summary = summary - 'set'/],
  ] as const) {
    it(`refuses | failed lookup | ${name}: ${what} can't be read, so nothing is paid for`, async () => {
      const send = await PAID[name].prepare(MINE);
      const before = calls();
      broken = query;
      await unreadable(await send(MINE));
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(calls() - before, 0, "paid calls");
    });
  }
  it("refuses | failed lookup | no price when which answers are already back can't be read", async () => {
    await savedSet(MINE);
    broken = /SET summary = summary - 'set'/;
    await unreadable(await estimate.POST(post("/x", { ...CHECK, property: MINE })));
  });
  it("refuses | failed lookup | questions that may be saved aren't 'nothing found', which sends people to pay for them", async () => {
    broken = /FROM history/i;
    await unreadable(await keywords.POST(post("/x", { property: MINE, action: "discover" })));
  });
  it("refuses | failed lookup | Fan-Out never looks as if nothing is tracked, whatever it's for", async () => {
    broken = /FROM aivis_sets WHERE scope=\$1 AND target/;
    for (const opts of [{}, { change: false }, { change: true }]) await assert.rejects(fanoutContext(MINE, opts), /^Error: db_unavailable$/);
    await unreadable(await fanout.GET(get("/x", { property: MINE })));
  });
  it("refuses | failed lookup | saved competitors don't look as if they're gone", async () => {
    broken = /FROM aivis_sets WHERE scope=\$1 ORDER/;
    await unreadable(await track.GET(get("/x", { property: MINE })));
  });
  it("refuses | failed lookup | paid answers are still collected when the first look for them fails", async () => {
    fake.readyBlocked = true;
    const id = await startedRun(MINE, "looked-for-twice.example");
    await until("it's sent", async () => fake.tasks.size === 2);
    await restart();
    fake.readyBlocked = false;
    broken = /FROM aivis_runs[\s\S]*status IN \('posting'/;
    assert.deepEqual(await runner.resumeRuns(), []);
    broken = null;
    await new Promise((r) => setTimeout(r, 50));
    assert.notEqual((await store.getRun(id))!.status, "done", "nothing else is collecting it");
    assert.equal((await track.GET(get("/x", { property: MINE }))).status, 200);
    await until("its answers are in", async () => (await store.getRun(id))?.status === "done");
  });

  /* ── what goes on working ── */

  it("keeps | a run already paid for is collected, though the request that found it is refused", async () => {
    fake.readyBlocked = true;
    const id = await startedRun(LOST, "collected.example");
    await until("it's sent", async () => fake.tasks.size === 2);
    const posts = fake.posts.length;
    await restart();
    fake.readyBlocked = false;
    await new Promise((r) => setTimeout(r, 50));
    assert.notEqual((await store.getRun(id))!.status, "done", "nothing else is collecting it");
    await refused(await track.GET(get("/x", { property: LOST })), 404, "unknown_property");
    await until("its answers are in", async () => (await store.getRun(id))?.status === "done");
    assert.equal((await store.getRun(id))!.done, 2);
    assert.equal(fake.posts.length, posts, "nothing more was paid for");
  });

  it("keeps | Stop works for a lost site, and when the sites can't be checked", async () => {
    for (const setUp of [() => undefined, () => void (account.unchecked = true)]) {
      const id = await pausedRun(LOST);
      setUp();
      const res = await run.POST(
        new NextRequest(`${ORIGIN}/x?property=${encodeURIComponent(LOST)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "stop" }) }),
        { params: Promise.resolve({ id }) },
      );
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(calls(), 0);
    }
  });

  it("keeps | Continue never reaches another site's run", async () => {
    const id = await pausedRun(LOST);
    const res = await run.POST(
      new NextRequest(`${ORIGIN}/x?property=${encodeURIComponent(MINE)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "continue", approvedRemaining: 1 }) }),
      { params: Promise.resolve({ id }) },
    );
    await refused(res, 404, "unknown_run");
    assert.equal(calls(), 0);
  });

  const READS: Record<string, (query: Record<string, string>) => Promise<Response>> = {
    "the overview": (q) => track.GET(get("/x", q)),
    "its keywords": (q) => keywords.GET(get("/x", q)),
    "its mentions": (q) => mentions.GET(get("/x", q)),
    "its reports": (q) => report.GET(get("/x", { ...q, domain: RIVAL })),
  };
  for (const [name, read] of Object.entries(READS)) {
    it(`refuses | reading ${name} | a site the account lost`, async () => {
      await refused(await read({ property: LOST }), 404, "unknown_property");
    });
    it(`keeps | reading ${name} | a site the account has, and that exact one offline`, async () => {
      assert.equal((await read({ property: MINE })).status, 200);
      account.unchecked = true;
      assert.equal((await read({ property: MINE })).status, 200);
      assert.equal(calls(), 0);
    });
  }

  it("keeps | offline, a read shows only the site it names", async () => {
    await savedSet(MINE, "only-mine.example");
    await savedSet(LOST, "only-lost.example");
    account.unchecked = true;
    const targets = ((await (await track.GET(get("/x", { property: MINE }))).json()) as { scope: string; sets: { target: string }[] });
    assert.equal(targets.scope, brainScopeOf(MINE));
    assert.ok(targets.sets.some((s) => s.target === "only-mine.example"));
    assert.ok(!targets.sets.some((s) => s.target === "only-lost.example"));
  });

  it("refuses | a selected site the account lost (the cookie) is no site, not that one", async () => {
    header.selected = LOST;
    const json = (await (await track.GET(get("/x"))).json()) as { property: string | null; scope: string; ownTarget: string };
    assert.deepEqual([json.property, json.scope, json.ownTarget], [null, "", ""]);
  });
});
