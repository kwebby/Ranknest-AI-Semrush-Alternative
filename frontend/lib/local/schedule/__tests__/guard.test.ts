// The one exception to "nothing paid runs unattended", and how narrow it is. checkApproval (lib/local/paid)
// refuses every Local order made inside withoutSpend (AI chat's background runs, /api/cron, the other
// schedules), except inside a schedule's grant (lib/local/schedule/grant), and then only within what the cap
// has left; a grant never lifts the other no-spend checks (AI chat's Local tools, embeddings). Only the
// schedule's runner opens one. Then, end to end through the REAL tracking route (made-up DataForSEO queue and
// balance, made-up keys inside these describe()s only): a due schedule writes its runs as the page does and the
// ledger keeps the cost DataForSEO reported; an identical manual "Update all" already starting is joined by
// paid.once, so nothing is bought twice; a cap below one run's price stops it before anything is bought.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import { db, noNetwork } from "./setup";
import { CENTER, mapsResult } from "../../grid/__tests__/fixtures";
import type { ScheduleNotice } from "../runner";

const paid = await import("../../paid");
const { withoutSpend, spendHeld } = await import("../../../ai/no-spend");
const grant = await import("../grant");
const runner = await import("../runner");
const store = await import("../store");
const local = await import("../../store");
const realLocalStore = await import("../../store");
const gridRunner = await import("../../grid/runner");
const { placeOf } = await import("../../place");
const { LOCAL_SERVICES } = await import("../../../ai/tools/svc/local");
const { embedMany } = await import("../../../ai/embeddings");
const t = await import("../types");

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const QUOTE = { price: 0.01, lines: ["x"], checked: "2026-10-28" };
const FAKE_KEYS = { DATAFORSEO_USERNAME: "made-up-login", DATAFORSEO_PASSWORD: "made-up-password" };

const errorOf = async (res: Response | null) => (res ? ((await res.json()) as { error?: string }).error : null);

describe("checkApproval: nothing paid runs unattended, except a schedule's run within its cap", () => {
  before(() => Object.assign(process.env, FAKE_KEYS));
  after(() => {
    for (const k of Object.keys(FAKE_KEYS)) delete process.env[k];
  });

  it("a click on a page (attended) is approved as before", async () => {
    assert.equal(await paid.checkApproval(QUOTE, 0.01), null);
    assert.equal(await errorOf(await paid.checkApproval(QUOTE, 0.009)), "price_changed");
  });

  it("anything unattended without a grant is refused: AI chat's background runs, /api/cron, the other schedules", async () => {
    const res = await withoutSpend(() => paid.checkApproval(QUOTE, 0.01));
    assert.equal(res?.status, 409);
    assert.equal(await errorOf(res), "held");
  });

  it("a schedule's run is approved only within what its cap has left, each order taking its price", async () => {
    const g = grant.grantFor("biz", "ledger", 0.025);
    const answers = await grant.withScheduledSpend(g, async () => [
      await paid.checkApproval(QUOTE, 0.01),
      await paid.checkApproval(QUOTE, 0.01),
      await paid.checkApproval(QUOTE, 0.01),
    ]);
    assert.equal(answers[0], null);
    assert.equal(answers[1], null);
    assert.equal(await errorOf(answers[2]), "held", "the third would pass the cap");
    assert.deepEqual(g.taken, [0.01, 0.01]);
    assert.equal(g.left, 0.005);
  });

  it("a closed grant approves nothing more: work a run set off can't spend", async () => {
    const g = grant.grantFor("biz", "ledger", 5);
    g.open = false;
    assert.equal(await errorOf(await grant.withScheduledSpend(g, () => paid.checkApproval(QUOTE, 0.01))), "held");
    assert.deepEqual(g.taken, []);
  });

  it("a grant with nothing left, or a bad amount, approves nothing", async () => {
    assert.equal(grant.grantFor("biz", "l", -1).left, 0);
    assert.equal(grant.grantFor("biz", "l", Number.NaN).left, 0);
    const g = grant.grantFor("biz", "l", 0);
    assert.equal(await errorOf(await grant.withScheduledSpend(g, () => paid.checkApproval(QUOTE, 0.01))), "held");
  });

  it("gives back what an order took but didn't send, never more than it took", async () => {
    const g = grant.grantFor("biz", "ledger", 1);
    await grant.withScheduledSpend(g, async () => {
      assert.equal(grant.takeScheduledSpend(0.3), true);
      const mark = g.taken.length;
      assert.equal(grant.takeScheduledSpend(0.2), true);
      assert.equal(grant.giveBack(g, mark, 0.05), 0.05, "a part of the last order");
      assert.equal(grant.giveBack(g, mark), 0.15, "the rest of it, never more than was taken since the mark");
      assert.equal(grant.giveBack(g, mark), 0, "already all given back");
      assert.equal(grant.giveBack(g, g.taken.length), 0, "nothing taken since: nothing back");
    });
    assert.deepEqual(g.returned, [0.05, 0.15]);
    assert.equal(g.left, 0.7, "1 − 0.3 − 0.2 + 0.2: the first order stays taken");
  });

  it("the grant doesn't leak out of the run", async () => {
    await grant.withScheduledSpend(grant.grantFor("biz", "l", 1), async () => assert.ok(grant.currentGrant()));
    assert.equal(grant.currentGrant(), null);
    assert.equal(grant.takeScheduledSpend(0), false, "outside a run nothing is taken");
    assert.equal(spendHeld(), false);
  });
});

describe("inside a grant, every other no-spend check still holds", () => {
  const prevFetch = globalThis.fetch;
  let calls = 0;
  before(() => {
    process.env.OPENAI_API_KEY = "made-up-openai-key";
    globalThis.fetch = (async (url: unknown) => {
      calls++;
      return noNetwork(url as string);
    }) as typeof fetch;
  });
  after(() => {
    delete process.env.OPENAI_API_KEY;
    globalThis.fetch = prevFetch;
  });

  it("AI chat's paid Local tools refuse, and embeddings send nothing even with a key set", async () => {
    await grant.withScheduledSpend(grant.grantFor("biz", "l", 5), async () => {
      assert.equal(spendHeld(), true, "the grant sits inside withoutSpend");
      assert.equal(LOCAL_SERVICES.localSpendHeld(), true, "local_run and local_review_reply stop before any order");
      assert.equal(await embedMany(["a page to embed"]), null);
    });
    assert.equal(calls, 0, "no embeddings request was made");
  });
});

describe("only the schedule's runner opens the exception", () => {
  /** Source files (not tests) under app/, lib/ and components/ whose code calls `name(`. */
  function callers(name: string): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === "__tests__" || entry.startsWith(".")) continue;
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry)) {
          const lines = readFileSync(full, "utf8").split("\n");
          if (lines.some((l) => l.includes(`${name}(`) && !/function\s/.test(l) && !l.trim().startsWith("*") && !l.trim().startsWith("//"))) out.push(path.relative(frontend, full));
        }
      }
    };
    for (const top of ["app", "lib", "components"]) walk(path.join(frontend, top));
    return out.sort();
  }

  it("withScheduledSpend is called by the runner alone, and takeScheduledSpend by checkApproval alone", () => {
    assert.deepEqual(callers("withScheduledSpend"), ["lib/local/schedule/runner.ts"]);
    assert.deepEqual(callers("takeScheduledSpend"), ["lib/local/paid.ts"]);
  });

  it("/api/cron and the other scheduled tasks still run inside withoutSpend, with no grant", () => {
    const cron = readFileSync(path.join(frontend, "app/api/cron/route.ts"), "utf8");
    assert.match(cron, /withoutSpend\(\(\) => runCron\(req\)\)/);
    assert.doesNotMatch(cron, /ScheduledSpend|schedule\/grant/);
    const tasks = readFileSync(path.join(frontend, "lib/schedule/tasks.ts"), "utf8");
    assert.match(tasks, /return withoutSpend\(\(\) => runTask\(row\)\)/);
    assert.doesNotMatch(tasks, /ScheduledSpend|schedule\/grant/);
  });
});

/* ───────────────────────────── end to end, through the real tracking route ───────────────────────────── */

const coordOf = (payload: Record<string, unknown>) => String(payload.location_coordinate).split(",").map(Number);

/** A made-up DataForSEO Maps queue: every task is ready at the next tasks_ready; each costs `taskCost`. */
function fakeQueue(taskCost = 0.0006) {
  const tasks = new Map<string, { payload: Record<string, unknown>; tag: string | null; collected: boolean }>();
  let id = 0;
  return {
    tasks,
    post: async (_path: string, payloads: Record<string, unknown>[]) =>
      payloads.map((payload) => {
        const taskId = `t-${++id}`;
        tasks.set(taskId, { payload, tag: (payload.tag as string) ?? null, collected: false });
        return { id: taskId, statusCode: 20100, statusMessage: "Task Created.", cost: taskCost, tag: (payload.tag as string) ?? null, result: null };
      }),
    ready: async () => [...tasks].filter(([, x]) => !x.collected).map(([taskId, x]) => ({ id: taskId, tag: x.tag, datePosted: null })),
    get: async (pathname: string) => {
      const taskId = decodeURIComponent(pathname.split("/").pop()!);
      const x = tasks.get(taskId)!;
      x.collected = true;
      const [lat, lng] = coordOf(x.payload);
      return { id: taskId, statusCode: 20000, statusMessage: "Ok.", cost: 0, tag: x.tag, result: mapsResult(lat, lng) };
    },
  };
}

describe("end to end through the real tracking route", () => {
  const prevFetch = globalThis.fetch;
  const notices: ScheduleNotice[] = [];
  let queue = fakeQueue();
  let clockMs = new Date(2026, 11, 7, 9, 0, 30).getTime();
  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  before(() => {
    Object.assign(process.env, FAKE_KEYS);
    // The made-up DataForSEO answers the balance (free); anything else still fails.
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/v3/appendix/user_data")) return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ money: { balance: 25 } }] }] }), { status: 200 });
      return noNetwork(url as string, init);
    }) as typeof fetch;
    runner.setScheduleTestDeps({
      now: () => clockMs,
      sleep: () => pause(5),
      pollMs: 5,
      maxFollowMs: 60_000,
      // The same in-process POST as AI chat's Local tools: the route's own handler.
      order: LOCAL_SERVICES.localOrder,
      balance: async (price) => {
        const refused = await paid.checkBalance(price);
        return refused ? String(((await refused.json()) as { message?: string }).message) : null;
      },
      business: local.getBusiness,
      engines: async () => ["chatgpt"],
      resume: () => gridRunner.resumeGridRuns(),
      notify: async (n) => void notices.push(n),
    });
  });
  after(() => {
    for (const k of Object.keys(FAKE_KEYS)) delete process.env[k];
    globalThis.fetch = prevFetch;
    runner.setScheduleTestDeps(null);
    gridRunner.setGridTestDeps(null);
  });

  async function settleGrid(businessId: string) {
    for (let i = 0; i < 400 && (await local.listRuns(businessId, "grid")).some((r) => r.status === "running"); i++) await pause(5);
  }

  beforeEach(async () => {
    await runner.settleScheduledRuns();
    for (const table of ["local_schedules", "local_schedule_runs", "local_runs", "local_businesses"]) await db.query(`DELETE FROM ${table}`);
    queue = fakeQueue();
    notices.length = 0;
    gridRunner.setGridTestDeps({ queue: queue as never, sleep: () => pause(1), now: () => Date.now(), pollMs: [1], directAfterMs: 60_000, giveUpMs: 3_600_000 });
  });

  async function business() {
    const place = placeOf({ cid: "c-e2e", title: "Bright Smile Dental", category: "Dentist", latitude: CENTER.lat, longitude: CENTER.lng, address_info: { city: "Austin" } })!;
    return (await local.addBusiness("sc-domain:e2e.example", place, { locationName: "Austin,Texas,United States", keywords: ["dentist"] }))!;
  }
  const PRICE = t.roundCap(49 * 0.0006); // "Update all" of one never-scanned keyword: 7 × 7 points, Standard

  it("an order made inside withoutSpend is refused before anything is written or sent", async () => {
    const b = await business();
    const reply = await withoutSpend(() => LOCAL_SERVICES.localOrder("tracking", { business: b.id, queue: "standard", approved: 1 }));
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error, "held");
    assert.equal((await local.listRuns(b.id)).length, 0);
    assert.equal(queue.tasks.size, 0);
  });

  it("a due schedule buys through the route as a click would, and the ledger keeps DataForSEO's cost", async () => {
    const b = await business();
    await store.saveSchedule(b.id, { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 1 }, paused: null, nextRun: new Date(2026, 11, 7, 9) });
    const report = await runner.tickLocalSchedules(clockMs);
    assert.deepEqual(report.started, [b.id]);
    await runner.settleScheduledRuns();
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "done");
    assert.equal(row.quoted, PRICE);
    const [run] = await local.listRuns(b.id, "grid");
    assert.deepEqual(row.parts[0].runIds, [run.id], "the run the route wrote");
    assert.equal(run.status, "done");
    assert.equal(queue.tasks.size, 49, "every point sent once");
    assert.equal(row.cost, t.roundCap(run.cost ?? -1), "the cost DataForSEO reported for its run");
    assert.equal(row.cost, PRICE);
    assert.equal(notices.length, 1);
    assert.match(notices[0].body, /This month: \$0\.029 of your \$1\.00 cap\./);
  });

  it("an identical manual Update all already starting is joined (paid.once): nothing is bought twice", async () => {
    const b = await business();
    // The manual order is held just before its run is written, so both orders see the same plan.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    gridRunner.setGridTestDeps({
      queue: queue as never, sleep: () => pause(1), now: () => Date.now(), pollMs: [1], directAfterMs: 60_000, giveUpMs: 3_600_000,
      store: { ...realLocalStore, startRun: (async (...args: Parameters<typeof realLocalStore.startRun>) => ((entered = true), await gate, realLocalStore.startRun(...args))) as typeof realLocalStore.startRun },
    });
    const manual = LOCAL_SERVICES.localOrder("tracking", { business: b.id, queue: "standard", approved: PRICE });
    for (let i = 0; i < 400 && !entered; i++) await pause(5);
    assert.ok(entered, "the manual order got as far as writing its run");

    await store.saveSchedule(b.id, { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 1 }, paused: null, nextRun: new Date(2026, 11, 7, 9) });
    await runner.tickLocalSchedules(clockMs);
    await runner.settleScheduledRuns();
    const [row] = await store.listLedger(b.id);
    assert.equal(row.parts[0].outcome, "joined");
    assert.match(row.parts[0].why!, /already running/);
    assert.equal(row.status, "skipped");
    assert.equal(row.cost, 0);

    release();
    assert.equal((await manual).status, 200);
    await settleGrid(b.id);
    assert.equal((await local.listRuns(b.id, "grid")).length, 1, "one run: the manual one");
    assert.equal(queue.tasks.size, 49, "each point bought once");
  });

  it("a cap below one run's price stops it before the route is asked to buy", async () => {
    const b = await business();
    await store.saveSchedule(b.id, { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 0.01 }, paused: null, nextRun: new Date(2026, 11, 7, 9) });
    await runner.tickLocalSchedules(clockMs);
    await runner.settleScheduledRuns();
    assert.equal((await store.listLedger(b.id))[0].status, "capped");
    assert.equal((await local.listRuns(b.id)).length, 0);
    assert.equal(queue.tasks.size, 0, "nothing sent");
    assert.match(notices[0].title, /paused by your cap/);
  });
});
