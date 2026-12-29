// Nothing is paid for twice. Each test counts what was paid for: Claude and Perplexity requests, or the
// tasks DataForSEO was given. It covers each way a request can fail, saves that fail or overlap, a
// restart while a request is out, and Continue. A request is only sent again by itself when it certainly
// wasn't charged. Run on the old runner, store and headline (SWAPS, see run.mjs), these fail.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { db } from "./setup";
import { FakeDfs, defaultScenario } from "./fakeDfs";
import type { VisPlatform } from "../types";

const store = await import("../store");
const runner = await import("../runner");
const { mergeKeywords, brandTermsFor } = await import("../keywords");
const { mentionHeadline } = await import("../../mentions/headline");

type Deps = NonNullable<Parameters<typeof runner.setRunnerTestDeps>[0]>;
type Ask = NonNullable<Deps["answer"]>;
const never = () => new Promise<never>(() => undefined);
const tick = () => new Promise<void>((r) => setImmediate(r));
const PAID = { answer: "About it.", sources: [{ url: "https://rival.com/x" }], cost: 0.0118 };

/** The app while it runs. Once it's closed, its loops stop at their next pause, for good. */
const apps: { closed: boolean }[] = [];
function useApp(fake: FakeDfs, answer: Ask = async () => PAID) {
  const app = { closed: false };
  apps.push(app);
  runner.setRunnerTestDeps({
    transport: fake, answer, languages: async () => null, now: () => 1_000_000,
    sleep: () => (app.closed ? never() : tick()),
    pollMs: { standard: 1, priority: 1 }, staleMs: { standard: 1e9, priority: 1e9 }, lostMs: { standard: 1e9, priority: 1e9 },
  });
  return app;
}

async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 8_000) {
  for (const start = Date.now(); !(await fn()); await new Promise((r) => setTimeout(r, 5))) if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
}
const finished = async (id: string) =>
  until(async () => ["done", "stopped", "error", "paused"].includes((await store.getRun(id))!.status) && !runner.getAivisJob(id)?.driving, "the run to finish or pause");

let sets = 0;
async function begin(platform: VisPlatform, n: number) {
  const target = `payonce-${++sets}.example`;
  const set = await store.ensureSet({ scope: target, target, own: true, brand: "kelmio" });
  const rows = mergeKeywords(new Map(), Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, source: "gsc" as const, impressions: 10_000 - i, clicks: 1, position: 5 })), brandTermsFor(target, "kelmio"));
  await store.saveKeywords(set.id, [...rows.values()]);
  const models: Record<string, string> = platform === "claude" ? { claude: "claude-haiku-4-5" } : {};
  const plan = await runner.planRun(
    { keywords: await store.loadKeywords(set.id), filter: {}, selection: { mode: "all", top: 100 }, kind: "all", platforms: [platform], queue: "standard", languageCode: "en", models },
    { languages: async () => null },
  );
  return runner.startRun({ set: (await store.getSetById(set.id))!, plan, platforms: [platform], queue: "standard", locationName: "United States", languageCode: "en", kind: "all", models });
}
const errorsOf = async (id: string) => (await store.skippedAndFailed(id)).map((c) => c.error ?? "");

/** Queries this matches go to `instead`, which can fail or wait, until the test ends. */
let hooked: { match: RegExp; instead: (real: () => Promise<unknown>) => Promise<unknown> } | null = null;
const query = db.query;
beforeEach(() => {
  hooked = null;
  db.query = ((text: string, params?: unknown[]) => {
    const real = () => query.call(db, text, params) as Promise<unknown>;
    return hooked?.match.test(text) ? hooked.instead(real) : real();
  }) as typeof db.query;
});
afterEach(() => {
  for (const app of apps) app.closed = true;
  hooked = null;
  db.query = query;
});
const SAVE = /UPDATE aivis_checks SET status='done'/;
const FAIL = /UPDATE aivis_checks SET status='failed'/;

const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
const UNCLEAR: [string, () => Error][] = [
  ["HTTP 500", () => new Error("dataforseo 500: model unavailable")],
  ["HTTP 502", () => new Error("dataforseo 502: Bad Gateway")],
  ["HTTP 504 with a page that mentions payment", () => new Error("dataforseo 504: <p>payment required, dataforseo 401</p>")],
  ["HTTP 408", () => new Error("dataforseo 408: Request Timeout")],
  ["DataForSEO's own 50000", () => new Error("dataforseo 50000: Internal Error.")],
  ["a timeout", timeout as () => Error],
  ["a dropped connection", () => new TypeError("fetch failed")],
  ["an unreadable reply", () => new SyntaxError("Unexpected end of JSON input")],
];
const UNCLEAR_ANSWER: [string, () => Error][] = [
  ...UNCLEAR,
  ["a task's own 50301", () => new Error("dataforseo task 50301: 3rd Party API Service Unavailable.")],
  ["a task that ran and failed", () => new Error("dataforseo task 40103: Task execution failed.")],
  ["a reply with no task", () => new Error("dataforseo: empty task list")],
  ["a reply with no answer", () => new Error("dataforseo: empty result")],
];

describe("Claude and Perplexity", () => {
  for (const [name, error] of UNCLEAR_ANSWER) {
    it(`asks once after ${name}`, async () => {
      let asked = 0;
      useApp(new FakeDfs(defaultScenario), async () => {
        asked += 1;
        throw Object.assign(error(), { cost: 0.02 });
      });
      const id = await begin("claude", 1);
      await finished(id);
      assert.equal(asked, 1, "paid requests");
      const run = (await store.getRun(id))!;
      assert.deepEqual([run.status, run.failed, run.cost], ["done", 1, 0.02], "it fails, with the cost that's known");
      assert.match((await errorsOf(id))[0], /may already have been charged/);
    });
  }

  for (const message of ["dataforseo 401: x", "dataforseo 402: Payment Required", "dataforseo 429: Too Many Requests", "dataforseo 40202: Rate limit", "dataforseo task 40202: Rate limit", "dataforseo_not_configured"]) {
    it(`asks again after ${message}, which wasn't charged, but only three times`, async () => {
      let asked = 0;
      useApp(new FakeDfs(defaultScenario), async () => {
        asked += 1;
        throw new Error(message);
      });
      const id = await begin("claude", 1);
      await finished(id);
      assert.equal(asked, 3);
      assert.doesNotMatch((await errorsOf(id))[0], /charged/);
    });
  }

  it("pauses after five unclear failures in a row, then sends only what was never sent", async () => {
    const asked: string[] = [];
    let works = true;
    useApp(new FakeDfs(defaultScenario), async (_provider, opts) => {
      asked.push(opts.prompt);
      if (works) {
        works = asked.length < 1; // the first is answered, so then three are asked at a time
        return PAID;
      }
      throw new Error("dataforseo 504: Gateway Timeout");
    });
    const id = await begin("claude", 12);
    await finished(id);
    assert.equal(asked.length, 6, "one answer, then five that failed");
    let run = (await store.getRun(id))!;
    assert.equal(run.status, "paused");
    assert.match(run.error ?? "", /5 times in a row.*may already have been charged/);
    const left = await runner.remainingPrice(id);
    assert.equal(left.checks, 6, "the five that failed aren't sent again");
    useApp(new FakeDfs(defaultScenario), async (_provider, opts) => (asked.push(opts.prompt), PAID));
    await assert.rejects(runner.continueRun(id, left.total + 1), /price_changed/);
    assert.equal(asked.length, 6, "a wrong price sends nothing");
    await runner.continueRun(id, left.total);
    await finished(id);
    run = (await store.getRun(id))!;
    assert.deepEqual([run.status, run.failed], ["done", 5]);
    assert.deepEqual([asked.length, new Set(asked).size], [12, 12], "each keyword was paid for once");
  });

  it("finishes, instead of waiting for nothing, when the last five are the ones that failed", async () => {
    let asked = 0;
    useApp(new FakeDfs(defaultScenario), async () => {
      asked += 1;
      throw new Error("dataforseo 500: x");
    });
    const id = await begin("claude", 5);
    await finished(id);
    assert.deepEqual([(await store.getRun(id))!.status, asked], ["done", 5]);
  });

  it("gives a paid answer its own tries at saving, however often asking was refused", async () => {
    let asked = 0;
    let saves = 0;
    useApp(new FakeDfs(defaultScenario), async () => {
      asked += 1;
      if (asked < 3) throw new Error("dataforseo 429: Too Many Requests");
      return PAID;
    });
    hooked = { match: SAVE, instead: (real) => (++saves < 5 ? Promise.reject(new Error("disk full")) : real()) };
    const id = await begin("claude", 1);
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([asked, saves], [3, 5], "two refused, one paid for, and five tries to save that one");
    assert.deepEqual([run.status, run.failed, run.cost], ["done", 0, 0.0118]);
  });

  it("fails a paid answer that can't be saved, with its cost, and never asks again", async () => {
    let asked = 0;
    useApp(new FakeDfs(defaultScenario), async () => ((asked += 1), PAID));
    hooked = { match: SAVE, instead: () => Promise.reject(new Error("disk full")) };
    const id = await begin("claude", 1);
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([asked, run.failed, run.cost], [1, 1, 0.0118]);
    assert.match((await errorsOf(id))[0], /paid for, but couldn't be saved/);
  });

  it("keeps the answer when nothing at all can be saved, then saves it", async () => {
    let asked = 0;
    let broken = 0;
    useApp(new FakeDfs(defaultScenario), async () => ((asked += 1), PAID));
    hooked = { match: new RegExp(`${SAVE.source}|${FAIL.source}`), instead: (real) => (++broken <= 8 ? Promise.reject(new Error("disk full")) : real()) };
    const id = await begin("claude", 1);
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([asked, run.status, run.failed, run.done], [1, "done", 0, 1]);
  });

  it("asks and saves once when two loops work on the same run", async () => {
    let asked = 0;
    let saves = 0;
    let reply = (_: typeof PAID) => {};
    useApp(new FakeDfs(defaultScenario), () => ((asked += 1), new Promise((r) => (reply = r))));
    let save = () => {};
    const held = new Promise<void>((r) => (save = r));
    hooked = { match: SAVE, instead: async (real) => ((saves += 1), await held, real()) };
    const id = await begin("claude", 1);
    await until(() => asked > 0, "the request");
    const job = runner.getAivisJob(id)!;
    job.driving = false; // as if a second loop started
    void runner.drive(id);
    for (let i = 0; i < 40; i++) await tick();
    assert.equal(asked, 1, "paid requests while the first is out");
    reply(PAID);
    await until(() => saves > 0, "the save");
    for (let i = 0; i < 40; i++) await tick();
    assert.equal(saves, 1, "saves while the first is being saved");
    save();
    await until(async () => (await store.getRun(id))!.status === "done", "the run");
    assert.deepEqual([asked, (await store.getRun(id))!.done], [1, 1]);
  });

  it("after a restart, doesn't ask again what was still out until the user says yes to paying again", async () => {
    let asked = 0;
    const app = useApp(new FakeDfs(defaultScenario), () => ((asked += 1), never()));
    const id = await begin("claude", 1);
    await until(() => asked > 0, "the request");
    app.closed = true;
    runner.forgetJobsForTest({ answers: true });
    useApp(new FakeDfs(defaultScenario), async () => ((asked += 1), PAID));
    await runner.resumeRuns({ force: true });
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([asked, run.status, run.unconfirmed], [1, "paused", 1]);
    assert.match(run.error ?? "", /may already have been charged and may still be running.*may charge for it twice/);
    const left = await runner.remainingPrice(id);
    assert.equal(left.checks, 1);
    await runner.continueRun(id, left.total);
    await finished(id);
    assert.deepEqual([asked, (await store.getRun(id))!.status], [2, "done"], "once more, and only after the yes");
  });
});

/** A DataForSEO that makes the tasks, then answers its first `times` POSTs some other way. It stops answering after `most` POSTs, so code that sends them forever still ends. */
function afterMaking(reply: (out: Awaited<ReturnType<FakeDfs["post"]>>) => Awaited<ReturnType<FakeDfs["post"]>>, times = 1, most = 12) {
  const fake = new FakeDfs(defaultScenario);
  const post = fake.post.bind(fake);
  let n = 0;
  fake.post = async (path, payloads) => {
    n += 1;
    if (n > most) return never();
    const out = await post(path, payloads);
    return n <= times ? reply(out) : out;
  };
  return fake;
}

describe("queued platforms", () => {
  const LOST: [string, Parameters<typeof afterMaking>[0]][] = [
    ...UNCLEAR.map(([name, error]): [string, Parameters<typeof afterMaking>[0]] => [name, () => { throw error(); }]),
    ["an empty reply", () => []],
    ["a reply that leaves some out", (out) => out.slice(0, 10)],
    ["a 5xxxx code for each task", (out) => out.map((e) => ({ ...e, id: "", statusCode: 50000, statusMessage: "Internal Error.", cost: 0 }))],
    ["tasks made without an id", (out) => out.map((e) => ({ ...e, id: "" }))],
  ];
  for (const [name, reply] of LOST) {
    it(`finds its tasks by their tags after ${name}, and never sends them again`, async () => {
      const fake = afterMaking(reply);
      useApp(fake);
      const id = await begin("chatgpt", 30);
      await finished(id);
      assert.equal(fake.tasks.size, 30, "tasks paid for");
      assert.equal(fake.posts.length, 1);
      const run = (await store.getRun(id))!;
      assert.deepEqual([run.status, run.done, run.failed], ["done", 30, 0], "every paid answer is kept");
    });
  }

  for (const message of ["dataforseo 429: Too Many Requests", "dataforseo 40000: You can set only one task at a time."]) {
    it(`sends again after ${message}, which made nothing`, async () => {
      const fake = new FakeDfs(defaultScenario);
      const post = fake.post.bind(fake);
      let refused = 0;
      fake.post = async (path, payloads) => {
        if (++refused < 3) throw new Error(message);
        return post(path, payloads);
      };
      useApp(fake);
      const id = await begin("chatgpt", 30);
      await finished(id);
      assert.deepEqual([fake.tasks.size, (await store.getRun(id))!.done], [30, 30]);
    });
  }

  /** 30 checks whose tasks were made, but whose reply was lost, before any of them has finished. */
  async function lost() {
    const fake = afterMaking(() => { throw new Error("dataforseo 504: Gateway Timeout"); });
    fake.readyBlocked = true;
    useApp(fake);
    const id = await begin("chatgpt", 30);
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([run.status, run.unconfirmed, fake.tasks.size], ["paused", 30, 30], "they wait for the user");
    assert.match(run.error ?? "", /may already have been charged and may still be running/);
    assert.doesNotMatch(run.error ?? "", /not charged/);
    return { fake, id, price: (await runner.remainingPrice(id)).total };
  }

  it("pauses after five unclear POSTs in a row: 500 tasks, never more", async () => {
    const fake = afterMaking(() => { throw new Error("dataforseo 504: Gateway Timeout"); }, 99);
    fake.readyBlocked = true;
    useApp(fake);
    const id = await begin("chatgpt", 700);
    await finished(id);
    const run = (await store.getRun(id))!;
    assert.deepEqual([fake.posts.length, fake.tasks.size, run.status, run.unconfirmed], [5, 500, "paused", 500]);
    assert.match(run.error ?? "", /5 times in a row.*may already have been charged/);
  });

  it("Continue collects what has finished since, instead of paying for it again", async () => {
    const { fake, id, price } = await lost();
    fake.readyBlocked = false;
    await runner.continueRun(id, price);
    await finished(id);
    assert.deepEqual([fake.tasks.size, fake.posts.length, (await store.getRun(id))!.done], [30, 1, 30]);
  });

  it("Continue sends nothing, and keeps the tags, when it can't look first", async () => {
    const { fake, id, price } = await lost();
    const ready = fake.ready.bind(fake);
    fake.ready = async () => { throw new Error("dataforseo 503: Service Unavailable"); };
    await assert.rejects(runner.continueRun(id, price), /look_failed/);
    assert.deepEqual([fake.posts.length, (await store.getRun(id))!.unconfirmed], [1, 30]);
    assert.ok((await store.inFlight(id, "chatgpt")).every((c) => c.tag), "every tag is still there");
    fake.ready = ready;
    fake.readyBlocked = false;
    await runner.continueRun(id, price);
    await finished(id);
    assert.deepEqual([fake.tasks.size, (await store.getRun(id))!.done], [30, 30]);
  });

  it("two Continues at once are one, and send what can't be found once", async () => {
    const { fake, id, price } = await lost();
    fake.tasks.clear(); // they were never made
    fake.readyBlocked = false;
    const first = runner.continueRun(id, price);
    const second = runner.continueRun(id, price);
    assert.ok(first === second, "the second joins the first");
    await Promise.all([first, second]);
    await finished(id);
    assert.deepEqual([fake.tasks.size, fake.posts.length, (await store.getRun(id))!.done], [30, 2, 30]);
  });

  it("Stop while Continue is looking sends nothing", async () => {
    const { fake, id, price } = await lost();
    let look = () => {};
    const looking = new Promise<void>((r) => (look = r));
    let asked = false;
    fake.ready = async () => ((asked = true), await looking, []);
    const going = runner.continueRun(id, price);
    await until(() => asked, "the last look");
    const stopping = runner.stopRun(id);
    look();
    await Promise.all([going, stopping]);
    await finished(id);
    assert.deepEqual([fake.posts.length, (await store.getRun(id))!.status], [1, "stopped"]);
  });
});

describe("Stop while Continue is starting", () => {
  // Each of Continue's own saves, in order. Whichever one Stop comes during, nothing more is sent.
  for (const [name, match] of [["the price", /UPDATE aivis_runs SET (estimate=\$2, )?error=NULL/], ["the checks", /status='pending', tag=NULL, error=NULL/], ["the run", /UPDATE aivis_runs SET status=\$2/]] as const) {
    it(`sends nothing when Stop is pressed while ${name} is being saved`, async () => {
      const fake = afterMaking(() => { throw new Error("dataforseo 504: Gateway Timeout"); });
      fake.readyBlocked = true;
      useApp(fake);
      const id = await begin("chatgpt", 30);
      await finished(id);
      const price = (await runner.remainingPrice(id)).total;
      let stopping: Promise<unknown> | null = null;
      hooked = { match, instead: async (real) => ((stopping ??= runner.stopRun(id)), real()) };
      await runner.continueRun(id, price);
      await until(() => !!stopping, "Stop");
      await stopping;
      await finished(id);
      assert.deepEqual([fake.posts.length, fake.tasks.size, (await store.getRun(id))!.status], [1, 30, "stopped"]);
    });
  }
});

describe("the headline", () => {
  it("says the saved reports couldn't be read, never that there are none", async () => {
    hooked = { match: /FROM history h/, instead: () => Promise.reject(new Error("disk full")) };
    await assert.rejects(mentionHeadline("payonce.example", "payonce.example"), /db_unavailable/);
  });
});
