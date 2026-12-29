// The queued pull, against a simulated DataForSEO queue and a real PGlite: task ids saved the moment they're given,
// nothing sent twice by itself (a lost answer is found by its tag; a restart only collects), refusals cost
// nothing, and the finished run leaves the overview's summary.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import "./setup";
import type { DfsQueueTransport, DfsReadyTask, DfsTaskEnvelope } from "@/lib/dataforseo/tasks";
import { NOW, resultSample } from "./fixture";

const store = await import("../../store");
const { placeOf } = await import("../../place");
const runner = await import("../runner");
const { isOwned } = await import("../../paid");
type PullData = import("../types").PullData;

const PATH = "/business_data/google/reviews";
const OWN = "1234567890123456789";

/** DataForSEO's queue, simulated: tasks are made on POST, listed by tasks_ready once ready, and collected by task_get. */
class FakeQueue implements DfsQueueTransport {
  posts: Record<string, unknown>[][] = [];
  gets = new Map<string, number>();
  tasks = new Map<string, { payload: Record<string, unknown>; collected: boolean; readyAt: number }>();
  readyCalls = 0;
  /** refuse: DataForSEO refuses the whole call. lost: the tasks are made but the answer never arrives. vanish: neither. */
  postMode: "ok" | "refuse" | "lost" | "vanish" = "ok";
  perTask: (payload: Record<string, unknown>) => { code: number; message: string } | null = () => null;
  getCode: (payload: Record<string, unknown>) => number = () => 20000;
  listReady = true;
  readyAfter = 1;
  private n = 0;

  async post(path: string, payloads: Record<string, unknown>[]): Promise<DfsTaskEnvelope[]> {
    assert.equal(path, `${PATH}/task_post`);
    this.posts.push(payloads);
    if (this.postMode === "refuse") throw new Error("dataforseo 40200: Payment Required.");
    if (this.postMode === "vanish") throw new Error("dataforseo 504: gateway timeout");
    const out = payloads.map((payload) => {
      const refused = this.perTask(payload);
      if (refused) return { id: `x${++this.n}`, statusCode: refused.code, statusMessage: refused.message, cost: 0, tag: String(payload.tag), result: null };
      const id = `task-${++this.n}`;
      this.tasks.set(id, { payload, collected: false, readyAt: this.readyCalls + this.readyAfter });
      return { id, statusCode: 20100, statusMessage: "Task Created.", cost: 0.00075 * (Number(payload.depth) / 10), tag: String(payload.tag), result: null };
    });
    if (this.postMode === "lost") throw new Error("dataforseo 500: the answer was lost");
    return out;
  }

  async ready(path: string): Promise<DfsReadyTask[]> {
    assert.equal(path, `${PATH}/tasks_ready`);
    this.readyCalls++;
    if (!this.listReady) return [];
    return [...this.tasks.entries()].filter(([, t]) => !t.collected && this.readyCalls >= t.readyAt).map(([id, t]) => ({ id, tag: String(t.payload.tag), datePosted: null }));
  }

  async get(path: string): Promise<DfsTaskEnvelope> {
    const m = new RegExp(`^${PATH}/task_get/([^/]+)$`).exec(path);
    assert.ok(m, `task_get without /advanced: ${path}`);
    const id = decodeURIComponent(m[1]);
    this.gets.set(id, (this.gets.get(id) ?? 0) + 1);
    const t = this.tasks.get(id);
    if (!t) throw new Error("dataforseo 404: no such task");
    if (this.readyCalls < t.readyAt && this.listReady) return { id, statusCode: 40602, statusMessage: "Task In Queue.", cost: 0, tag: null, result: null };
    t.collected = true;
    const code = this.getCode(t.payload);
    if (code !== 20000) return { id, statusCode: code, statusMessage: code === 40102 ? "No Search Results." : "Error.", cost: 0, tag: null, result: null };
    return { id, statusCode: 20000, statusMessage: "Ok.", cost: 0, tag: null, result: [resultSample({ cid: t.payload.cid, title: t.payload.cid === OWN ? "Sample Dental Studio" : `Rival ${t.payload.cid}` })] };
  }
}

const tick = () => new Promise<void>((r) => setImmediate(r));
let clock = NOW;
let fake: FakeQueue;

function useFake(over: Partial<import("../runner").ReviewDeps> = {}) {
  fake = new FakeQueue();
  runner.setReviewTestDeps({
    transport: fake, sleep: () => tick(), now: () => clock,
    pollMs: { standard: [1], priority: [1] }, staleMs: { standard: 1e12, priority: 1e12 }, lostMs: { standard: 1e12, priority: 1e12 }, giveUpMs: 1e13,
    ...over,
  });
}

async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 8_000) {
  for (const start = Date.now(); !(await fn()); await new Promise((r) => setTimeout(r, 5))) if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
}
const settled = async (id: string) => {
  await until(async () => (await store.getRun(id))?.status !== "running" && !isOwned(id), "the pull to finish");
  return (await store.getRun<PullData>(id))!;
};

let businesses = 0;
async function business() {
  const place = placeOf({ cid: OWN, title: "Sample Dental Studio", latitude: 30.27, longitude: -97.74, rating: { value: 4.6, votes_count: 214 } })!;
  const b = await store.addBusiness(`sc-domain:reviews-${++businesses}.example`, place, { locationName: "United States" });
  return b!;
}

const TWO = [
  { cid: OWN, name: "Sample Dental Studio", own: true, depth: 50, mode: "first" as const },
  { cid: "rival-1", name: "Rival One", own: false, depth: 100, mode: "first" as const },
];
const start = async (businessId: string, targets = TWO, queue: "standard" | "priority" = "standard") =>
  (await runner.startPull({ businessId, label: "Newest 50 + 1 competitor", queue, locationName: "United States", languageCode: "en", targets }))!;

beforeEach(() => {
  clock = NOW;
});

describe("a review pull", () => {
  it("sends one task_post, saves the task ids before collecting, and finishes with the overview's summary", async () => {
    useFake();
    fake.readyAfter = 2;
    const b = await business();
    const run = await start(b.id);
    // Saved the moment DataForSEO answered: nothing collected yet.
    assert.deepEqual(run.data.targets.map((t) => [t.status, !!t.taskId]), [["posted", true], ["posted", true]]);
    assert.equal(run.status, "running");
    assert.equal(fake.posts.length, 1);
    assert.deepEqual(fake.posts[0][0], { cid: OWN, location_name: "United States", language_code: "en", depth: 50, sort_by: "newest", priority: 1, tag: run.data.targets[0].tag });
    const done = await settled(run.id);
    assert.equal(done.status, "done");
    assert.equal(fake.posts.length, 1, "nothing sent again");
    const own = done.data.targets[0];
    assert.equal(own.reviews.length, 5);
    assert.equal(own.info?.rating, 4.6);
    // DataForSEO's reported cost: 5 × 10 and 10 × 10 reviews at $0.00075.
    assert.equal(done.cost, 0.01125);
    const [summary] = (await store.listRuns(b.id, "reviews")).map((r) => r.summary);
    // 5 reviews, 2 answered. DataForSEO stopped short (5 of 50 asked, Google counts 214), so the pace is read over
    // what came back: Oct 1 to Dec 5 is 65 days, 5 / (65 / 30.4375) = 2.34 a month.
    assert.deepEqual(summary, { count: 5, average: 4.6, responseRate: 0.4, perMonth: 2.34 });
  });

  it("asks for Priority with priority 2", async () => {
    useFake();
    const b = await business();
    const run = await start(b.id, [TWO[0]], "priority");
    assert.equal(fake.posts[0][0].priority, 2);
    await settled(run.id);
  });

  it("finds a POST whose answer was lost by its tag, and never sends it again", async () => {
    useFake();
    fake.postMode = "lost";
    const b = await business();
    const run = await start(b.id);
    assert.deepEqual(run.data.targets.map((t) => [t.status, t.taskId]), [["posting", null], ["posting", null]]);
    assert.match(run.data.targets[0].note ?? "", /may have been charged/);
    const done = await settled(run.id);
    assert.equal(done.status, "done");
    assert.deepEqual(done.data.targets.map((t) => t.status), ["done", "done"]);
    assert.equal(fake.posts.length, 1);
  });

  it("charges nothing and fails when DataForSEO refuses the whole POST", async () => {
    useFake();
    fake.postMode = "refuse";
    const b = await business();
    const run = await start(b.id);
    const done = await settled(run.id);
    assert.equal(done.status, "failed");
    assert.match(done.note ?? "", /Nothing was charged/);
    assert.equal(done.cost, 0);
    assert.equal(fake.tasks.size, 0);
  });

  it("fails only the task DataForSEO refused for payment, and says it wasn't charged", async () => {
    useFake();
    fake.perTask = (p) => (p.cid === "rival-1" ? { code: 40200, message: "Payment Required." } : null);
    const b = await business();
    const done = await settled((await start(b.id)).id);
    assert.equal(done.status, "done");
    assert.deepEqual(done.data.targets.map((t) => t.status), ["done", "failed"]);
    assert.match(done.note ?? "", /Rival One: .*wasn't charged/);
  });

  it("calls a POST that never answered and never showed up 'may have been charged', after a while", async () => {
    useFake({ lostMs: { standard: 60_000, priority: 60_000 } });
    fake.postMode = "vanish";
    const b = await business();
    const run = await start(b.id);
    await until(async () => fake.readyCalls >= 3, "a few sweeps");
    assert.equal((await store.getRun(run.id))!.status, "running", "it waits before giving up");
    clock = NOW + 61_000;
    const done = await settled(run.id);
    assert.equal(done.status, "failed");
    assert.deepEqual(done.data.targets.map((t) => t.status), ["unconfirmed", "unconfirmed"]);
    assert.match(done.note ?? "", /may have been charged/);
    assert.equal(fake.posts.length, 1);
  });

  it("finishes a business Google shows no reviews for", async () => {
    useFake();
    fake.getCode = (p) => (p.cid === "rival-1" ? 40102 : 20000);
    const b = await business();
    const done = await settled((await start(b.id)).id);
    assert.deepEqual(done.data.targets.map((t) => [t.status, t.reviews.length]), [["done", 5], ["done", 0]]);
  });

  it("asks for a task by its id when tasks_ready never lists it", async () => {
    useFake({ staleMs: { standard: 1_000, priority: 1_000 } });
    fake.listReady = false;
    const b = await business();
    const run = await start(b.id);
    clock = NOW + 2_000;
    const done = await settled(run.id);
    assert.equal(done.status, "done");
    assert.ok([...fake.gets.values()].every((n) => n === 1));
  });

  it("after a restart, collects a pull that was paid for without sending anything, with one collector", async () => {
    useFake();
    const b = await business();
    // The app stopped after DataForSEO gave the ids: a run marked running, with nobody collecting it.
    const tasks = await fake.post(`${PATH}/task_post`, [{ cid: OWN, depth: 50, tag: "rnrv:restart" }]);
    fake.posts = [];
    const data: PullData = {
      version: 1, queue: "standard", locationName: "United States", languageCode: "en",
      targets: [{ cid: OWN, name: "Sample Dental Studio", own: true, depth: 50, mode: "first", tag: "rnrv:restart", taskId: tasks[0].id, status: "posted", postedAt: new Date(NOW).toISOString(), cost: 0.00375, note: null, info: null, reviews: [], collectedAt: null }],
    };
    const run = (await store.startRun(b.id, "reviews", "Newest 50", data))!;
    await Promise.all([runner.resumePulls(), runner.resumePulls()]);
    const done = await settled(run.id);
    assert.equal(done.status, "done");
    assert.equal(done.data.targets[0].reviews.length, 5);
    assert.equal(fake.posts.length, 0, "nothing sent after a restart");
    assert.equal(fake.gets.get(tasks[0].id), 1, "one collector");
    assert.equal(done.cost, 0.00375);
  });
});

describe("one collector per pull", () => {
  it("never takes a pull being started for one the app stopped", async () => {
    useFake();
    fake.readyAfter = 3;
    const b = await business();
    const starting = start(b.id);
    const resumes = Promise.all([runner.resumePulls(), runner.resumePulls(), runner.resumePulls()]);
    const run = await starting;
    await resumes;
    await runner.resumePulls();
    const done = await settled(run.id);
    assert.equal(done.status, "done");
    assert.equal(fake.posts.length, 1);
    assert.ok([...fake.gets.values()].every((n) => n === 1), "each task collected once");
  });
});

describe("one pull buys a business's reviews at a time", () => {
  const input = (businessId: string, targets: import("../order").OrderTarget[]) => ({ businessId, label: "x", queue: "standard" as const, locationName: "United States", languageCode: "en", targets });

  it("refuses a second, different order for the same business made at the same moment, and nothing of it is sent", async () => {
    useFake();
    fake.readyAfter = 3;
    const b = await business();
    // Two different orders arriving together: each checks and claims with no await in between.
    const first = runner.beginPull(input(b.id, TWO));
    const second = runner.beginPull(input(b.id, [{ ...TWO[1], depth: 50 }]));
    const other = runner.beginPull(input(b.id, [{ cid: "rival-2", name: "Rival Two", own: false, depth: 50, mode: "first" }]));
    assert.ok("started" in first);
    assert.ok("clash" in second && second.clash.cid === "rival-1", "the shared business is refused");
    assert.ok("started" in other, "a business nobody is buying goes ahead");
    const [a, c] = await Promise.all([(first as { started: Promise<{ id: string } | null> }).started, (other as { started: Promise<{ id: string } | null> }).started]);
    assert.equal(fake.posts.length, 2);
    assert.deepEqual(fake.posts.flat().map((p) => p.cid).sort(), [OWN, "rival-1", "rival-2"]);
    await settled(a!.id);
    await settled(c!.id);
    // Settled: it can be ordered again.
    const again = runner.beginPull(input(b.id, [{ ...TWO[1], depth: 50 }]));
    assert.ok("started" in again);
    await settled((await again.started)!.id);
  });

  it("refuses an order for a business a pull the app stopped in the middle of is still collecting", async () => {
    useFake();
    fake.readyAfter = 4;
    const b = await business();
    const tasks = await fake.post(`${PATH}/task_post`, [{ cid: "rival-9", depth: 50, tag: "rnrv:stopped" }]);
    fake.posts = [];
    const data: PullData = {
      version: 1, queue: "standard", locationName: "United States", languageCode: "en",
      targets: [{ cid: "rival-9", name: "Rival Nine", own: false, depth: 50, mode: "first", tag: "rnrv:stopped", taskId: tasks[0].id, status: "posted", postedAt: new Date(NOW).toISOString(), cost: 0.00375, note: null, info: null, reviews: [], collectedAt: null }],
    };
    const run = (await store.startRun(b.id, "reviews", "Newest 50", data))!;
    await runner.resumePulls();
    const refused = runner.beginPull(input(b.id, [{ cid: "rival-9", name: "Rival Nine", own: false, depth: 20, mode: "new" }]));
    assert.ok("clash" in refused);
    assert.equal(fake.posts.length, 0, "nothing sent for the refused order");
    await settled(run.id);
    const later = runner.beginPull(input(b.id, [{ cid: "rival-9", name: "Rival Nine", own: false, depth: 20, mode: "new" }]));
    assert.ok("started" in later);
    await settled((await later.started)!.id);
  });
});

describe("the refusal rule", () => {
  it("knows which failures certainly cost nothing", () => {
    assert.equal(runner.refusedUncharged("dataforseo 40200: Payment Required."), true);
    assert.equal(runner.refusedUncharged("dataforseo 401: Unauthorized"), true);
    assert.equal(runner.refusedUncharged("dataforseo_not_configured"), true);
    assert.equal(runner.refusedUncharged("dataforseo 500: oops"), false);
    assert.equal(runner.refusedUncharged("dataforseo 50000: Internal Error."), false);
    assert.equal(runner.refusedUncharged("fetch failed"), false);
    assert.equal(runner.refusedUncharged("dataforseo task 40501: Invalid Field"), false);
  });
});
