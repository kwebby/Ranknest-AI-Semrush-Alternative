// The Local schedule's runner (lib/local/schedule/runner) on a REAL PGlite (./setup) and a fake clock, with the
// paid routes stood in for (each answers as its route does: a quote without `approved`, the run written and its
// id with it). It never runs while off or without a cap; a run missed while the app was closed runs once; the
// quotes come first and nothing is ordered when the month's scheduled spend plus the quote would pass the cap
// (then it pauses until the 1st and says so once); orders happen only inside the one exception, each with its
// own quote approved; the ledger keeps what the runs really cost; an identical manual order already running is
// joined, not bought twice; and a run cut off by a restart is picked up and finished.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { db } from "./setup";
import type { LocalOrderReply } from "../../../ai/tools/svc/local";
import type { ScheduleNotice } from "../runner";

const store = await import("../store");
const runner = await import("../runner");
const t = await import("../types");
const local = await import("../../store");
const { placeOf } = await import("../../place");
const { spendHeld } = await import("../../../ai/no-spend");
const grantModule = await import("../grant");
type Grant = import("../grant").ScheduledSpendGrant;
const { currentGrant } = grantModule;

const PROPERTY = "sc-domain:schedule.example";
const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s, 0);
/** Monday 7 December 2026, 09:00:30 local: just after a weekly Monday-09:00 run came due. */
const MON = at(2026, 12, 7, 9, 0, 30);
let clockMs = MON.getTime();

type Kind = "tracking" | "reviews" | "ai";
const PRICES: Record<Kind, number> = { tracking: 0.0294, reviews: 0.0015, ai: 0.012 };
type Order = { kind: Kind; body: Record<string, unknown>; held: boolean; grantLeft: number | null };
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Stand-ins for the routes and the rest. An approved order writes a real run (as the route does, before
 * anything is sent); the run finishes at the next sleep with `share` of its price as the cost DataForSEO
 * reported.
 */
function fake(
  opts: {
    prices?: Partial<Record<Kind, number>>;
    share?: number;
    reply?: (o: Order) => LocalOrderReply | null;
    short?: string | null;
    onResume?: () => Promise<void>;
    /** How an ordered run ends (default done). */
    endAs?: "done" | "interrupted" | "failed";
    /** Called at every sleep of a followed run, with how many there were before. */
    onSleep?: (n: number) => Promise<void>;
  } = {},
) {
  const orders: Order[] = [];
  const notices: ScheduleNotice[] = [];
  const pending: { id: string; cost: number }[] = [];
  let resumes = 0;
  let sleeps = 0;
  runner.setScheduleTestDeps({
    now: () => clockMs,
    sleep: async () => {
      await opts.onSleep?.(sleeps++);
      for (const p of pending.splice(0)) await local.updateRun(p.id, { status: opts.endAs ?? "done", cost: p.cost });
    },
    pollMs: 1,
    maxFollowMs: 60_000,
    order: async (kind, body) => {
      const o: Order = { kind: kind as Kind, body, held: spendHeld(), grantLeft: currentGrant()?.left ?? null };
      orders.push(o);
      const custom = opts.reply?.(o);
      if (custom) return custom;
      const price = opts.prices?.[kind as Kind] ?? PRICES[kind as Kind];
      if (body.approved === undefined) {
        const items = [{ keyword: "dentist", price: round(price / 2) }, { keyword: "emergency dentist", price: round(price / 2) }];
        return { status: 200, body: { quote: { price, lines: [`${kind}: $${price}`], checked: "2026-10-28" }, ...(kind === "tracking" ? { plan: { items } } : {}) } };
      }
      const run = (await local.startRun(String(body.business), kind === "tracking" ? "grid" : kind === "reviews" ? "reviews" : "ai", `${kind} (scheduled)`, {}))!;
      pending.push({ id: run.id, cost: round(price * (opts.share ?? 0.9)) });
      if (kind === "tracking") return { status: 200, body: { started: [{ keyword: "dentist", runId: run.id }], skipped: [] } };
      if (kind === "reviews") return { status: 200, body: { run: { id: run.id }, joined: false } };
      return { status: 200, body: { runId: run.id, joined: false } };
    },
    balance: async () => opts.short ?? null,
    business: local.getBusiness,
    engines: async () => ["chatgpt", "gemini"],
    resume: async () => {
      resumes++;
      await opts.onResume?.();
    },
    notify: async (n) => {
      notices.push(n);
    },
  });
  return { orders, notices, pending, resumes: () => resumes };
}

async function wipe() {
  await runner.settleScheduledRuns();
  for (const table of ["local_schedules", "local_schedule_runs", "local_runs", "local_businesses"]) await db.query(`DELETE FROM ${table}`);
}

async function business(extra: { prompts?: string[]; keywords?: string[] } = {}) {
  const place = placeOf({ cid: "c-bright", title: "Bright Smile Dental", category: "Dentist", latitude: 30.2672, longitude: -97.7431, address_info: { city: "Austin" } })!;
  const b = (await local.addBusiness(PROPERTY, place, { locationName: "Austin,Texas,United States", keywords: extra.keywords ?? ["dentist", "emergency dentist"] }))!;
  return extra.prompts ? (await local.updateBusiness(b.id, { prompts: extra.prompts }))! : b;
}

async function turnOn(id: string, s: Partial<import("../types").LocalScheduleSettings>, nextRun: Date | null) {
  const settings = { ...t.DEFAULT_SCHEDULE, capUsd: 1, ...s };
  return store.saveSchedule(id, { enabled: true, settings, anchor: t.anchorFor(settings, clockMs), paused: null, nextRun });
}

async function tickAt(when: Date) {
  clockMs = when.getTime();
  const report = await runner.tickLocalSchedules(clockMs);
  await runner.settleScheduledRuns();
  return report;
}

const approvedOrders = (orders: Order[]) => orders.filter((o) => o.body.approved !== undefined);

describe("when a schedule runs", () => {
  beforeEach(wipe);

  it("never while it's off, or without a cap", async () => {
    const f = fake();
    const b = await business();
    await store.saveSchedule(b.id, { enabled: false, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 1 }, nextRun: at(2026, 12, 7, 9) });
    assert.deepEqual((await tickAt(MON)).started, [], "off");
    await store.saveSchedule(b.id, { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: null }, nextRun: at(2026, 12, 7, 9) });
    assert.deepEqual((await tickAt(MON)).started, [], "on but without a cap");
    await store.saveSchedule(b.id, { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 1 }, paused: { by: "member" }, nextRun: at(2026, 12, 7, 9) });
    assert.deepEqual((await tickAt(MON)).started, [], "paused by the user");
    assert.equal(f.orders.length, 0, "not even a quote");
    assert.equal((await store.listLedger(b.id)).length, 0);
  });

  it("a run missed while the app was closed runs once, and the next is worked out from now", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, { every: "weekly", weekday: 1, hour: 9 }, at(2026, 12, 7, 9));
    // Closed from before Mon 7 Dec until Wed 30 Dec: three Mondays went by.
    const report = await tickAt(at(2026, 12, 30, 15));
    assert.deepEqual(report.started, [b.id]);
    const ledger = await store.listLedger(b.id);
    assert.equal(ledger.length, 1, "one run, not three");
    assert.equal(ledger[0].dueAt, at(2026, 12, 7, 9).toISOString(), "it remembers when it was due");
    assert.equal((await store.getSchedule(b.id))!.nextRun, at(2027, 1, 4, 9).toISOString(), "the next Monday after now");
    assert.deepEqual((await tickAt(at(2026, 12, 30, 15, 1))).started, [], "and nothing more until then");
    assert.equal((await store.listLedger(b.id)).length, 1);
    assert.equal(f.notices.length, 1);
  });

  it("two ticks at once start one run", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    clockMs = MON.getTime();
    const [x, y] = await Promise.all([runner.tickLocalSchedules(clockMs), runner.tickLocalSchedules(clockMs)]);
    await runner.settleScheduledRuns();
    assert.equal(x.started.length + y.started.length, 1);
    assert.equal(approvedOrders(f.orders).length, 1, "one order of the tracked keywords");
  });

  it("drops the schedule of a business that was deleted", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    await local.deleteBusiness(b.id);
    await tickAt(MON);
    assert.equal(await store.getSchedule(b.id), null);
    assert.equal(f.orders.length, 0);
  });
});

describe("a run", () => {
  beforeEach(wipe);

  it("quotes first, then orders each part inside the one exception with its own quote approved; the ledger keeps the real cost", async () => {
    const f = fake({ share: 0.9 });
    const b = await business({ prompts: ["best dentist in austin", "emergency dentist open now"] });
    await turnOn(b.id, { reviews: true, ai: true, capUsd: 1 }, at(2026, 12, 7, 9));
    await tickAt(MON);

    const quotes = f.orders.filter((o) => o.body.approved === undefined);
    const orders = approvedOrders(f.orders);
    assert.deepEqual(quotes.map((o) => o.kind), ["tracking", "reviews", "ai"]);
    assert.ok(quotes.every((o) => o.held && o.grantLeft === null), "quotes are free and unattended: no grant");
    assert.deepEqual(orders.map((o) => o.kind), ["tracking", "reviews", "ai"]);
    assert.ok(orders.every((o) => o.held), "still withoutSpend: everything else that checks it holds back");
    assert.ok(orders.every((o) => o.grantLeft === 1), "inside a grant of what's left under the cap");
    assert.deepEqual(orders.map((o) => o.body.approved), [PRICES.tracking, PRICES.reviews, PRICES.ai], "each order approves its own quote, never more");
    assert.deepEqual(orders[0].body, { business: b.id, queue: "standard", approved: PRICES.tracking }, "the tracked keywords at their last settings, Standard");
    assert.deepEqual(orders[1].body, { business: b.id, own: { mode: "new", depth: 20 }, queue: "standard", approved: PRICES.reviews }, "only the new reviews");
    assert.deepEqual(orders[2].body, { business: b.id, prompts: ["best dentist in austin", "emergency dentist open now"], engines: ["chatgpt", "gemini"], mode: "standard", approved: PRICES.ai }, "every tracked question, on the last check's engines");

    const [row] = await store.listLedger(b.id);
    const real = round(0.9 * PRICES.tracking) + round(0.9 * PRICES.reviews) + round(0.9 * PRICES.ai);
    assert.equal(row.status, "done");
    assert.equal(row.quoted, t.roundCap(PRICES.tracking + PRICES.reviews + PRICES.ai));
    assert.equal(row.cost, t.roundCap(real), "what DataForSEO reported, not the quote");
    assert.deepEqual(row.parts.map((p) => [p.kind, p.outcome, p.runIds.length]), [["tracking", "started", 1], ["reviews", "started", 1], ["ai", "started", 1]]);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, t.roundCap(real));

    assert.equal(f.notices.length, 1);
    const [n] = f.notices;
    assert.equal(n.tone, "success");
    assert.match(n.title, /Scheduled tracking for Bright Smile Dental ran/);
    assert.match(n.body, /Map scans of 1 keyword; The newest 20 reviews; 2 AI questions on 2 engines/);
    assert.match(n.body, new RegExp(`Cost \\${t.usdText(t.roundCap(real)).replace(".", "\\.")}`));
    assert.match(n.body, /This month: \$0\.039 of your \$1\.00 cap\./);
    assert.equal(n.href, `/local/tracking?business=${b.id}&view=update`);
    assert.equal(currentGrant(), null, "the grant doesn't leak out of the run");
    assert.equal(spendHeld(), false);
  });

  it("Live orders Live, and reviews at Priority", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, { reviews: true, speed: "live" }, at(2026, 12, 7, 9));
    await tickAt(MON);
    const [track, reviews] = approvedOrders(f.orders);
    assert.equal(track.body.queue, "live");
    assert.equal(reviews.body.queue, "priority");
  });

  it("keeps the month's spend when a run it bought is deleted later", async () => {
    fake({ share: 1 });
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    await local.deleteRun(row.parts[0].runIds[0]);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, PRICES.tracking, "deleting a run doesn't give the cap back");
  });

  it("leaves out what it can't order, and says why", async () => {
    const f = fake({
      reply: (o) => (o.kind === "reviews" && o.body.approved === undefined ? { status: 400, body: { error: "order", message: "Pull your reviews once before asking for only the new ones." } } : null),
    });
    const b = await business();
    await turnOn(b.id, { reviews: true, ai: true }, at(2026, 12, 7, 9));
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.deepEqual(row.parts.map((p) => [p.kind, p.outcome]), [["tracking", "started"], ["reviews", "skipped"], ["ai", "skipped"]]);
    assert.match(row.parts[1].why!, /Pull your reviews once/);
    assert.equal(row.parts[2].why, "No AI questions are tracked yet.");
    assert.equal(row.quoted, PRICES.tracking, "only what is ordered is quoted");
    assert.deepEqual(approvedOrders(f.orders).map((o) => o.kind), ["tracking"]);
  });

  it("a manual order of the same thing already running is joined: nothing is bought twice", async () => {
    // As the tracking route answers when paid.once joins an identical order (or every keyword is scanning).
    const f = fake({ reply: (o) => (o.body.approved !== undefined ? { status: 409, body: { error: "running", message: "This update is already running." } } : null) });
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "skipped");
    assert.equal(row.parts[0].outcome, "joined");
    assert.equal(row.cost, 0);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0);
    assert.equal((await local.listRuns(b.id)).length, 0, "no run of its own");
    assert.match(f.notices[0].body, /already running/);
  });

  it("orders nothing when the balance doesn't cover it, says so, and keeps its next time", async () => {
    const short = "Your DataForSEO balance is $0.01, and this costs $0.029. Nothing was bought.";
    const f = fake({ short });
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    await tickAt(MON);
    assert.equal(approvedOrders(f.orders).length, 0);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "failed");
    assert.equal(row.cost, 0);
    assert.equal((await store.getSchedule(b.id))!.nextRun, at(2026, 12, 14, 9).toISOString());
    assert.equal(f.notices[0].tone, "error");
    assert.match(f.notices[0].body, /balance is \$0\.01/);
  });
});

describe("the monthly cap", () => {
  beforeEach(wipe);

  it("refuses a run that would pass it, pauses until the 1st, tells the user once, and runs again next month", async () => {
    const f = fake({ share: 1 });
    const b = await business();
    await turnOn(b.id, { capUsd: 0.05 }, at(2026, 12, 7, 9));
    // Earlier this month the schedule spent $0.03.
    await store.addLedger({ businessId: b.id, month: "2026-12", trigger: "schedule", status: "done", phase: "finished", parts: [], quoted: 0.03, cost: 0.03, dueAt: null, at: at(2026, 12, 1, 9).getTime(), finished: true });

    await tickAt(MON);
    assert.equal(approvedOrders(f.orders).length, 0, "0.03 + 0.0294 > 0.05: nothing ordered");
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "capped");
    assert.equal(row.quoted, PRICES.tracking);
    const s = (await store.getSchedule(b.id))!;
    assert.deepEqual(s.paused, { by: "cap", until: at(2027, 1, 1).toISOString() });
    assert.equal(s.nextRun, at(2027, 1, 4, 9).toISOString(), "the first Monday of next month");
    assert.equal(f.notices.length, 1);
    assert.equal(f.notices[0].tone, "info", "the cap did its job: not a failure");
    assert.match(f.notices[0].title, /paused by your cap/);
    assert.match(f.notices[0].body, /would cost about \$0\.029, and \$0\.030 of your \$0\.05 monthly cap is used\. Nothing was bought\. It starts again on 1 Jan/);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.03, "a stopped run counts nothing");

    // Even if its time came round again this month, it stays paused, and says nothing more.
    await store.saveSchedule(b.id, { nextRun: at(2026, 12, 14, 9) });
    assert.deepEqual((await tickAt(at(2026, 12, 14, 9, 0, 30))).started, []);
    assert.equal(f.notices.length, 1);

    // The month changes: January's spend starts at nothing, and the run fits.
    await store.saveSchedule(b.id, { nextRun: at(2027, 1, 4, 9) });
    assert.deepEqual((await tickAt(at(2027, 1, 4, 9, 0, 30))).started, [b.id]);
    const [jan] = await store.listLedger(b.id);
    assert.equal(jan.month, "2027-01");
    assert.equal(jan.status, "done");
    assert.equal((await store.getSchedule(b.id))!.paused, null, "the cap's pause is over");
    assert.equal((await store.spentIn(b.id, "2027-01")).spent, PRICES.tracking);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.03, "December keeps its own");
  });

  it("a cap smaller than one run's price stops the first run", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, { capUsd: 0.01 }, at(2026, 12, 7, 9));
    await tickAt(MON);
    assert.equal(approvedOrders(f.orders).length, 0);
    assert.equal((await store.listLedger(b.id))[0].status, "capped");
  });

  it("counts a run in the month it started, across midnight on the 31st", async () => {
    fake({ share: 1 });
    const b = await business();
    await turnOn(b.id, { capUsd: 0.03, every: "monthly", monthDay: 1, hour: 0 }, at(2026, 12, 31, 23, 30));
    await tickAt(at(2026, 12, 31, 23, 30, 30));
    assert.equal((await store.listLedger(b.id))[0].month, "2026-12");
    // Half an hour later it's January: December's run doesn't count, so January's fits under the same cap.
    await store.saveSchedule(b.id, { nextRun: at(2027, 1, 1, 0) });
    await tickAt(at(2027, 1, 1, 0, 0, 30));
    const [jan, dec] = await store.listLedger(b.id);
    assert.equal(jan.month, "2027-01");
    assert.equal(jan.status, "done");
    assert.equal(dec.status, "done");
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, PRICES.tracking);
    assert.equal((await store.spentIn(b.id, "2027-01")).spent, PRICES.tracking);
  });

  it("counts a run still being collected at its quote, so the next can't slip past the cap", async () => {
    const b = await business();
    await store.addLedger({ businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "following", parts: [], quoted: 0.04, cost: null, dueAt: null, at: at(2026, 12, 7, 9).getTime() });
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.04);
  });
});

describe("after a restart", () => {
  beforeEach(wipe);

  it("a run cut off while its work was collected is followed to the end, at its real cost", async () => {
    const b = await business();
    const r1 = (await local.startRun(b.id, "grid", "dentist", {}))!;
    const r2 = (await local.startRun(b.id, "grid", "emergency dentist", {}))!;
    const f = fake({
      // What the runners do on the next start: queued work already posted is collected (free).
      onResume: async () => {
        await local.updateRun(r1.id, { status: "done", cost: 0.02 });
        await local.updateRun(r2.id, { status: "done", cost: 0.025 });
      },
    });
    await turnOn(b.id, {}, at(2026, 12, 14, 9));
    await store.addLedger({
      businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "following", quoted: 0.0588, dueAt: at(2026, 12, 7, 9).toISOString(), at: at(2026, 12, 7, 9).getTime(),
      parts: [{ kind: "tracking", label: "Map scans of 2 keywords", quoted: 0.0588, runIds: [r1.id, r2.id], outcome: "started", why: null }],
    });
    const report = await tickAt(MON);
    assert.equal(report.resumed, 1);
    assert.equal(f.resumes(), 1, "the runners were resumed (free)");
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "done");
    assert.equal(row.cost, 0.045);
    assert.match(row.note!, /restarted/);
    assert.equal(f.notices.length, 1);
    assert.equal(approvedOrders(f.orders).length, 0, "nothing ordered again");
  });

  it("a run cut off while ordering finishes as cut off, counted at its quote", async () => {
    const b = await business();
    const r = (await local.startRun(b.id, "grid", "dentist", {}))!;
    await local.updateRun(r.id, { status: "done", cost: 0.01 });
    const f = fake();
    await store.addLedger({
      businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "ordering", quoted: 0.06, dueAt: null, at: at(2026, 12, 7, 9).getTime(),
      parts: [
        { kind: "tracking", label: "Map scans", quoted: 0.05, runIds: [r.id], outcome: "started", why: null },
        { kind: "reviews", label: "The newest 20 reviews", quoted: 0.01, runIds: [], outcome: "quoted", why: null },
      ],
    });
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "interrupted");
    assert.equal(row.cost, 0.06, "it may have ordered the rest: counted at the quote");
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.06);
    assert.match(f.notices[0].title, /was cut off/);
    assert.equal(approvedOrders(f.orders).length, 0, "nothing is ordered again by itself");
  });
});

describe("what the month counts (review fixes)", () => {
  beforeEach(wipe);
  const { takeScheduledSpend } = grantModule;

  it("a followed run that ends interrupted counts at least its part's quote, after a restart too", async () => {
    const b = await business();
    const r1 = (await local.startRun(b.id, "grid", "dentist", {}))!;
    const r2 = (await local.startRun(b.id, "grid", "emergency dentist", {}))!;
    fake({
      // On the next start the runners collect what was queued; Live work in flight is marked interrupted.
      onResume: async () => {
        await local.updateRun(r1.id, { status: "done", cost: 0.01 });
        await local.updateRun(r2.id, { status: "interrupted", cost: 0, note: "In flight when the app stopped. It may have been charged." });
      },
    });
    await store.addLedger({
      businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "following", quoted: 0.05, dueAt: null, at: at(2026, 12, 7, 9).getTime(),
      parts: [{ kind: "tracking", label: "Map scans of 2 keywords", quoted: 0.05, runIds: [r1.id, r2.id], outcome: "started", why: null }],
    });
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.status, "partial");
    assert.equal(row.cost, 0.05, "not the $0.01 its runs report: the interrupted one may have been charged");
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.05);
  });

  it("so does a run that fails after sending, without a restart", async () => {
    fake({ share: 0.2, endAs: "failed" });
    const b = await business();
    await turnOn(b.id, {}, at(2026, 12, 7, 9));
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.cost, PRICES.tracking);
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, PRICES.tracking);
  });

  it("keeps the highest cost each run reported: a run deleted while the scheduled run goes on can't lower it", async () => {
    const b = await business();
    const r1 = (await local.startRun(b.id, "grid", "dentist", {}))!;
    const r2 = (await local.startRun(b.id, "grid", "emergency dentist", {}))!;
    fake({
      onResume: async () => void (await local.updateRun(r1.id, { cost: 0.03 })),
      onSleep: async (n) => {
        if (n > 0) return;
        // Deleted by a path that doesn't ask (the route now refuses), then the other one finishes.
        await local.deleteRun(r1.id);
        await local.updateRun(r2.id, { status: "done", cost: 0.01 });
      },
    });
    await store.addLedger({
      businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "following", quoted: 0.02, dueAt: null, at: at(2026, 12, 7, 9).getTime(),
      parts: [{ kind: "tracking", label: "Map scans of 2 keywords", quoted: 0.02, runIds: [r1.id, r2.id], outcome: "started", why: null }],
    });
    await tickAt(MON);
    const [row] = await store.listLedger(b.id);
    assert.equal(row.cost, 0.04, "0.03 seen for the deleted run + 0.01");
    assert.deepEqual(row.parts[0].costs, { [r1.id]: 0.03, [r2.id]: 0.01 }, "kept on the ledger row itself");
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.04);
  });

  it("the runs route won't delete a run of a scheduled run that's still going", async () => {
    const route = await import("../../../../app/api/local/runs/[id]/route");
    const b = await business();
    const r = (await local.startRun(b.id, "grid", "dentist", {}))!;
    await local.updateRun(r.id, { status: "done", cost: 0.02 });
    const row = (await store.addLedger({
      businessId: b.id, month: "2026-12", trigger: "schedule", status: "running", phase: "following", quoted: 0.02, dueAt: null, at: at(2026, 12, 7, 9).getTime(),
      parts: [{ kind: "tracking", label: "Map scans", quoted: 0.02, runIds: [r.id], outcome: "started", why: null }],
    }))!;
    const del = () => route.DELETE(new Request(`http://localhost/api/local/runs/${r.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: r.id }) });
    const refused = await del();
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: string }).error, "scheduled");
    assert.ok(await local.getRun(r.id), "still there");
    await store.updateLedger(row.id, { status: "done", phase: "finished", cost: 0.02, finishedAt: MON.getTime() });
    assert.equal((await del()).status, 200, "once the scheduled run is settled it can go");
    assert.equal((await store.spentIn(b.id, "2026-12")).spent, 0.02, "and the month keeps what it cost");
  });

  it("a higher cap that still stops a run says so again; the same cap doesn't repeat itself", async () => {
    const f = fake();
    const b = await business();
    await turnOn(b.id, { capUsd: 0.05 }, at(2026, 12, 7, 9));
    await store.addLedger({ businessId: b.id, month: "2026-12", trigger: "schedule", status: "done", phase: "finished", parts: [], quoted: 0.03, cost: 0.03, dueAt: null, at: at(2026, 12, 1, 9).getTime(), finished: true });
    await tickAt(MON);
    assert.equal(f.notices.length, 1);
    // The user raises the cap a little (it clears the pause), but 0.03 + 0.0294 still doesn't fit.
    await turnOn(b.id, { capUsd: 0.055 }, at(2026, 12, 14, 9));
    await tickAt(at(2026, 12, 14, 9, 0, 30));
    assert.equal(f.notices.length, 2, "a second notice, for the new cap");
    assert.match(f.notices[1].body, /of your \$0\.055 monthly cap/);
    assert.notEqual(f.notices[1].dedupeKey, f.notices[0].dedupeKey, "a new key: the store keeps it");
    // The same cap, stopped again the same month: the same key, so the notification store (one row per key)
    // shows nothing new.
    await turnOn(b.id, { capUsd: 0.055 }, at(2026, 12, 21, 9));
    await tickAt(at(2026, 12, 21, 9, 0, 30));
    assert.equal(f.notices[2].dedupeKey, f.notices[1].dedupeKey);
    assert.equal(new Set(f.notices.map((n) => n.dedupeKey)).size, 2);
    assert.equal(approvedOrders(f.orders).length, 0);
  });

  it("gives back to the grant what a joined or refused order took, and a left-out keyword's price", async () => {
    const seen: { grant: Grant | null } = { grant: null };
    // As checkApproval: the price is taken from the grant, then the route joins, refuses or starts.
    fake({
      reply: (o) => {
        if (o.body.approved === undefined) return null;
        seen.grant ??= currentGrant();
        assert.ok(takeScheduledSpend(o.body.approved as number), "the grant covers it");
        if (o.kind === "tracking") return { status: 409, body: { error: "running", message: "This update is already running." } };
        if (o.kind === "ai") return { status: 402, body: { error: "balance_short", message: "Your DataForSEO balance is $0.00." } };
        return null; // reviews: started
      },
    });
    const b = await business({ prompts: ["best dentist in austin"] });
    await turnOn(b.id, { reviews: true, ai: true, capUsd: 1 }, at(2026, 12, 7, 9));
    await tickAt(MON);
    assert.ok(seen.grant);
    const g = seen.grant;
    assert.deepEqual(g.taken, [PRICES.tracking, PRICES.reviews, PRICES.ai]);
    assert.deepEqual(g.returned, [PRICES.tracking, PRICES.ai], "joined and refused: given back");
    assert.equal(g.left, round(1 - PRICES.reviews), "only what was sent is used up");
    const [row] = await store.listLedger(b.id);
    assert.deepEqual(row.parts.map((p) => p.outcome), ["joined", "started", "refused"]);
    assert.equal(row.quoted, PRICES.reviews, "the ledger's quote is what was ordered");
  });

  it("a keyword left out while ordering gives its price back too", async () => {
    const seen: { grant: Grant | null } = { grant: null };
    const b = await business();
    const run = (await local.startRun(b.id, "grid", "dentist", {}))!;
    // The route starts one keyword and leaves the other out (a scan of it began meanwhile).
    const f = fake({
      reply: (o) => {
        if (o.body.approved === undefined || o.kind !== "tracking") return null;
        seen.grant ??= currentGrant();
        takeScheduledSpend(o.body.approved as number);
        return { status: 200, body: { started: [{ keyword: "dentist", runId: run.id }], skipped: [{ keyword: "emergency dentist", why: "a scan of it started meanwhile" }] } };
      },
      onSleep: async () => void (await local.updateRun(run.id, { status: "done", cost: 0.0147 })),
    });
    await turnOn(b.id, { capUsd: 1 }, at(2026, 12, 7, 9));
    await tickAt(MON);
    assert.ok(seen.grant);
    const g = seen.grant;
    assert.deepEqual(g.returned, [round(PRICES.tracking / 2)], "the left-out keyword's own price");
    assert.equal(g.left, round(1 - PRICES.tracking / 2));
    const [row] = await store.listLedger(b.id);
    assert.equal(row.parts[0].quoted, round(PRICES.tracking / 2));
    assert.equal(row.quoted, round(PRICES.tracking / 2));
    assert.match(row.parts[0].why!, /emergency dentist/);
    assert.equal(f.notices.length, 1);
  });

  it("tells the page how many other businesses have a schedule on, and their caps together", async () => {
    fake();
    const route = await import("../../../../app/api/local/schedule/route");
    const b1 = await business();
    const place = (cid: string, name: string) => placeOf({ cid, title: name, category: "Dentist", latitude: 30.3, longitude: -97.7, address_info: { city: "Austin" } })!;
    const b2 = (await local.addBusiness(PROPERTY, place("c-two", "Lone Star Dental"), { keywords: ["dentist"] }))!;
    const b3 = (await local.addBusiness(PROPERTY, place("c-three", "Capitol Smiles"), { keywords: ["dentist"] }))!;
    await turnOn(b1.id, { capUsd: 1 }, null);
    await turnOn(b2.id, { capUsd: 2.5 }, null);
    await store.saveSchedule(b3.id, { enabled: false, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 9 } });
    await store.saveSchedule("gone-business", { enabled: true, settings: { ...t.DEFAULT_SCHEDULE, capUsd: 50 } });
    const res = await route.GET(new Request(`http://localhost/api/local/schedule?business=${b1.id}`));
    const reply = (await res.json()) as import("../types").ScheduleReply;
    assert.deepEqual(reply.others, { count: 1, caps: 2.5 }, "only other businesses' schedules that are on (and still exist)");
    await store.deleteSchedule("gone-business");
  });
});
