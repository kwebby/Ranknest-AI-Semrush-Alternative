// The schedule ticker (lib/schedule/ticker) and the notification API against a REAL PGlite
// (./harness), on a fake clock (services().now) with every job stubbed: a due task runs once,
// through the same server functions the pages use, FREE (the audit's paid checks forced off whatever
// the saved settings say; llms.txt never with AI; backups local, never with settings); a run missed
// while the app was closed runs once at the next start, not once per missed day; one task at a time
// and one tick at a time; a run cut off by a restart is reported; a busy backup waits ten minutes;
// reminders raise one notification each (late ones say so; a deleted or done note raises none); the
// next-run math holds across daylight-saving changes and month ends; GET/POST /api/notifications
// answer the app's own pages only.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { db, setToolServiceOverrides } from "./harness";

const store = await import("../../../schedule/store");
const { tick, settleRunningTasks } = await import("../../../schedule/ticker");
const { nextRunAfter, cadenceWords } = await import("../../../schedule/cadence");
const { normalizeAuditConfig } = await import("../../../audit/config");
const planner = await import("../../../planner/store");
const route = await import("../../../../app/api/notifications/route");

/** Monday 19 October 2026, 09:00:30 local — the first run of an "every Monday 09:00". */
const RUN_AT = new Date(2026, 9, 19, 9, 0, 30);
let clockMs = RUN_AT.getTime();
const calls: { audit: unknown[]; il: unknown[]; sync: string[]; backup: unknown[]; llms: unknown[]; llmsSaved: unknown[] } = {
  audit: [],
  il: [],
  sync: [],
  backup: [],
  llms: [],
  llmsSaved: [],
};
let current: Parameters<typeof setToolServiceOverrides>[0] = {};

function stubs(extra: Record<string, unknown> = {}) {
  for (const k of Object.keys(calls) as (keyof typeof calls)[]) calls[k] = [];
  let polls = 0;
  current = {
    now: () => clockMs,
    sleep: async () => undefined,
    pollMs: 1,
    plannerToday: () => new Date(clockMs),
    // The site's saved settings turn Lighthouse and AI visibility ON: a scheduled run must not use them.
    getAuditSettings: async () => ({ config: normalizeAuditConfig({ crawl: { maxPages: 300 }, modules: { cwv: true, aiVisibility: true, aiAnalysis: true } }) }),
    findRunningAuditJob: () => null,
    startAuditJob: (input: unknown, opts: unknown) => (calls.audit.push({ input, opts }), "audit-job-1"),
    // Running twice, then done: the run follows the job to its end.
    getAuditJob: (id: string) =>
      ++polls < 3
        ? { id, status: "running" }
        : { id, status: "done", savedId: "run-abc", report: { siteHealth: 82, pagesCrawled: 148, counts: { errors: 12, warnings: 30 } } },
    scheduleFindInternalLinks: async () => null,
    scheduleStartInternalLinks: async (property: string, source: string) => (calls.il.push({ property, source }), "il-1"),
    getInternalLinksJob: () => ({ status: "done", saved: "yes", runId: "crawl-of-this-run", map: { stats: { pages: 312, orphans: 14, opportunities: 40 } } }),
    syncProperty: async (site: string) => (calls.sync.push(site), { generatedAt: "2026-10-19T09:00:00.000Z" }),
    scheduleStartBackup: async (req: unknown) => (calls.backup.push(req), { id: "backup-1" }),
    scheduleBackupJob: async () => ({ status: "done", result: { archiveBytes: 5 * 1024 * 1024, delivered: [{ destination: "local", ok: true }] } }),
    scheduleGenerateLlms: async (input: unknown) => (calls.llms.push(input), { pages: [{}, {}, {}] }),
    scheduleSaveLlms: async (...args: unknown[]) => (calls.llmsSaved.push(args), "llms-1"),
    ...extra,
  } as unknown as Parameters<typeof setToolServiceOverrides>[0];
  setToolServiceOverrides(current);
}

/** One tick at `at`, every task it started followed to its end. */
async function tickAt(at: Date, opts: { tasks?: boolean } = {}) {
  clockMs = at.getTime();
  setToolServiceOverrides(current);
  const report = await tick(opts);
  await settleRunningTasks();
  return report;
}

async function wipe() {
  await settleRunningTasks();
  await db.query("DELETE FROM schedules");
  await db.query("DELETE FROM notifications");
  await db.query("DELETE FROM planner_items");
}

const weeklyAudit = (over: Partial<Parameters<typeof store.createSchedule>[0]> = {}) =>
  store.createSchedule({
    property: "sc-domain:kelmio.example",
    scope: "kelmio.example",
    kind: "audit",
    params: { max_pages: 500 },
    cadence: { every: "weekly", weekday: 1, time: "09:00" },
    createdBy: "chat",
    nextRun: new Date(2026, 9, 19, 9, 0),
    ...over,
  }) as Promise<import("../../../schedule/types").ScheduleRecord>;

const notifications = async () =>
  (await db.query<{ kind: string; tone: string; title: string; body: string; href: string | null; read_at: string | null; due_at: Date }>(
    "SELECT kind, tone, title, body, href, read_at, due_at FROM notifications ORDER BY created_at",
  )).rows;

const iso = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m, d, h, min).toISOString();

describe("the schedule ticker", () => {
  beforeEach(async () => {
    await wipe();
    stubs();
  });
  after(() => setToolServiceOverrides(null));

  it("runs a due task once, free, and records the result and a notification", async () => {
    const s = await weeklyAudit();
    assert.equal((await tickAt(new Date(2026, 9, 19, 8, 59))).started, null, "not due a minute early");
    const report = await tickAt(RUN_AT);
    assert.equal(report.started, s.id);
    assert.equal(calls.audit.length, 1);
    const { input, opts } = calls.audit[0] as { input: { target: string; siteUrl: string; config: ReturnType<typeof normalizeAuditConfig>; trustTarget: boolean }; opts: { scope: string } };
    assert.equal(input.target, "kelmio.example");
    assert.equal(input.siteUrl, "sc-domain:kelmio.example");
    assert.equal(input.trustTarget, true);
    assert.deepEqual(opts, { scope: "kelmio.example" });
    assert.equal(input.config.crawl.maxPages, 500, "the page cap the schedule fixed");
    assert.equal(input.config.modules.cwv, false, "Lighthouse off, whatever the saved settings say");
    assert.equal(input.config.modules.aiVisibility, false, "AI visibility off");
    assert.equal(input.config.modules.aiAnalysis, false, "AI analysis off");

    const after = (await store.getSchedule(s.id))!;
    assert.equal(after.lastResult?.status, "done");
    assert.equal(after.lastResult?.summary, "Health 82 · 148 pages · 12 errors, 30 warnings");
    assert.equal(after.lastResult?.href, "/seo/audit/run-abc");
    assert.equal(after.lastRun, RUN_AT.toISOString());
    assert.equal(after.nextRun, iso(2026, 9, 26, 9), "next Monday");
    const [n] = await notifications();
    assert.deepEqual([n.kind, n.tone, n.title, n.body, n.href], ["task", "success", "Site audit of kelmio.example finished", after.lastResult!.summary, "/seo/audit/run-abc"]);

    // The same minute again, and the minute after: nothing more runs.
    await tickAt(RUN_AT);
    await tickAt(new Date(RUN_AT.getTime() + 60_000));
    assert.equal(calls.audit.length, 1);
    assert.equal((await notifications()).length, 1);
  });

  it("a run missed while the app was closed runs once at the next start, not once per missed day", async () => {
    const s = (await store.createSchedule({
      property: "sc-domain:kelmio.example",
      scope: "kelmio.example",
      kind: "gsc_refresh",
      params: {},
      cadence: { every: "daily", time: "07:00" },
      createdBy: "chat",
      nextRun: new Date(2026, 9, 9, 7, 0), // ten days ago
    }))!;
    const start = new Date(2026, 9, 19, 9, 0, 30);
    await tickAt(start);
    await tickAt(new Date(start.getTime() + 60_000));
    await tickAt(new Date(start.getTime() + 120_000));
    assert.deepEqual(calls.sync, ["sc-domain:kelmio.example"], "once");
    const after = (await store.getSchedule(s.id))!;
    assert.equal(after.nextRun, iso(2026, 9, 20, 7), "worked out from now: tomorrow 07:00");
    assert.match(after.lastResult!.summary, /Search Console data and reports rebuilt/);
  });

  it("one task at a time, one tick at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    stubs({ syncProperty: async (site: string) => (calls.sync.push(site), await gate, { generatedAt: "2026-10-19T09:00:00.000Z" }) });
    await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "gsc_refresh", params: {}, cadence: { every: "daily", time: "09:00" }, createdBy: "chat", nextRun: new Date(2026, 9, 19, 9) });
    await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "backup", params: {}, cadence: { every: "daily", time: "09:00" }, createdBy: "chat", nextRun: new Date(2026, 9, 19, 9) });
    clockMs = RUN_AT.getTime();
    setToolServiceOverrides(current);
    const [a, b] = await Promise.all([tick(), tick()]);
    assert.equal([a, b].filter((r) => r.busy).length, 1, "the second tick waited for the first and did nothing");
    assert.equal([a, b].filter((r) => r.started).length, 1);
    // The first task is still running: the next tick starts nothing.
    assert.equal((await tick()).started, null);
    assert.equal(calls.backup.length, 0);
    release();
    await settleRunningTasks();
    await tickAt(new Date(RUN_AT.getTime() + 60_000));
    assert.equal(calls.sync.length, 1);
    assert.equal(calls.backup.length, 1, "the second task runs once the first is done");
    assert.deepEqual(calls.backup[0], { destinations: ["local"], trigger: "scheduled" }, "this computer only, and a scheduled backup never folds settings in");
  });

  it("a run cut off by a restart is reported once; a busy backup waits ten minutes", async () => {
    const cut = await weeklyAudit();
    await db.query("UPDATE schedules SET last_result = $2::jsonb, last_run = $3 WHERE id = $1", [cut.id, JSON.stringify({ status: "running", at: "2026-10-12T07:00:00.000Z", summary: "Running…" }), "2026-10-12T07:00:00.000Z"]);
    await tickAt(new Date(2026, 9, 18, 12)); // not due yet; the sweep still sees it
    assert.equal((await store.getSchedule(cut.id))!.lastResult?.status, "interrupted");
    const [n] = await notifications();
    assert.equal(n.title, "Site audit of kelmio.example did not finish");
    await tickAt(new Date(2026, 9, 18, 12, 1));
    assert.equal((await notifications()).length, 1, "reported once");

    await wipe();
    stubs({ scheduleStartBackup: async () => Promise.reject(Object.assign(new Error("Another backup, restore or cleanup is still running."), { code: "busy" })) });
    const b = (await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "backup", params: {}, cadence: { every: "daily", time: "09:00" }, createdBy: "chat", nextRun: new Date(2026, 9, 19, 9) }))!;
    await tickAt(RUN_AT);
    const waiting = (await store.getSchedule(b.id))!;
    assert.equal(waiting.lastResult?.status, "waiting");
    assert.match(waiting.lastResult!.summary, /Trying again at 09:10/);
    assert.equal(waiting.nextRun, new Date(RUN_AT.getTime() + 10 * 60_000).toISOString());
    assert.equal((await notifications()).length, 0, "no notification for a run that has not happened");
  });

  it("a one-time task runs once and switches off; a failure says so", async () => {
    stubs({ syncProperty: async () => Promise.reject(new Error("not_connected")) });
    const s = (await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "gsc_refresh", params: {}, cadence: { every: "once", date: "2026-10-19", time: "09:00" }, createdBy: "chat" , now: new Date(2026, 9, 18).getTime() }))!;
    await tickAt(RUN_AT);
    const after = (await store.getSchedule(s.id))!;
    assert.equal(after.enabled, false);
    assert.equal(after.nextRun, null);
    assert.equal(after.lastResult?.status, "error");
    const [n] = await notifications();
    assert.deepEqual([n.tone, n.title, n.href], ["error", "Search Console refresh for kelmio.example failed", "/properties"]);
    assert.match(n.body, /Google is not connected/);
  });

  it("llms.txt is rebuilt without AI, and the internal-links crawl uses the schedule's source", async () => {
    await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "llms_refresh", params: { max_pages: 80, source: "gsc" }, cadence: { every: "daily", time: "09:00" }, createdBy: "chat", nextRun: new Date(2026, 9, 19, 9) });
    await store.createSchedule({ property: "sc-domain:kelmio.example", scope: "kelmio.example", kind: "internal_links", params: { source: "sitemap" }, cadence: { every: "daily", time: "09:00" }, createdBy: "chat", nextRun: new Date(2026, 9, 19, 9) });
    await tickAt(RUN_AT);
    await tickAt(new Date(RUN_AT.getTime() + 60_000));
    assert.equal(calls.llms.length, 1);
    assert.deepEqual(calls.llms[0], { source: "gsc", domain: "kelmio.example", siteUrl: "sc-domain:kelmio.example", maxPages: 80, useAi: false, trustTarget: true });
    assert.deepEqual((calls.llmsSaved[0] as unknown[])[3], { scope: "kelmio.example", trigger: "schedule" });
    assert.deepEqual(calls.il, [{ property: "sc-domain:kelmio.example", source: "sitemap" }]);
    const all = await notifications();
    assert.equal(all.find((n) => n.title.startsWith("Internal-links crawl"))?.href, "/seo/internal-links?tab=overview&run=crawl-of-this-run", "this run's own crawl");
    const titles = all.map((n) => `${n.title}: ${n.body}`);
    assert.ok(titles.includes("llms.txt rebuild for kelmio.example finished: llms.txt rebuilt from 3 pages (no AI summary)."), titles.join(" | "));
    assert.ok(titles.includes("Internal-links crawl of kelmio.example finished: 312 pages · 14 orphans · 40 link opportunities"), titles.join(" | "));
  });
});

describe("reminders and the notification API", () => {
  beforeEach(async () => {
    await wipe();
    stubs();
  });

  async function noteWithReminder(at: Date, markdown = "Call Ana about the launch") {
    const [placed] = (await planner.addNotes([{ day: "2026-10-19", markdown, time: "09:00", color: "yellow" }], "sc-domain:kelmio.example"))!;
    const r = (await store.addReminder({ property: "sc-domain:kelmio.example", scope: "kelmio.example", at, text: "Call Ana", itemId: placed.item.id }))!;
    return { item: placed.item, reminder: r };
  }

  it("a due reminder raises one notification, with the note's current words and a link to it", async () => {
    const { item, reminder } = await noteWithReminder(new Date(2026, 9, 19, 9, 0));
    assert.equal((await tickAt(new Date(2026, 9, 19, 8, 59))).reminders, 0);
    await db.query("UPDATE planner_items SET data = jsonb_set(data, '{data,markdown}', '\"Call Ana — bring the deck\"') WHERE id = $1", [item.id]);
    assert.equal((await tickAt(new Date(2026, 9, 19, 9, 0, 10))).reminders, 1);
    assert.equal((await tickAt(new Date(2026, 9, 19, 9, 1))).reminders, 0, "never twice");
    const all = await notifications();
    assert.equal(all.length, 1);
    assert.deepEqual([all[0].kind, all[0].title, all[0].href], ["reminder", "Call Ana — bring the deck", `/dashboard/planner?view=day&date=2026-10-19&focus=${item.id}`]);
    assert.equal(all[0].body, "Reminder for Mon 19 Oct 2026, 09:00");
    const after = (await store.getSchedule(reminder.id))!;
    assert.equal(after.enabled, false);
    assert.equal(after.lastResult?.status, "done");
  });

  it("a reminder missed while the app was closed fires at the next start and says when it was due", async () => {
    await noteWithReminder(new Date(2026, 9, 19, 9, 0));
    await tickAt(new Date(2026, 9, 19, 14, 30));
    const [n] = await notifications();
    assert.equal(n.body, "Reminder for Mon 19 Oct 2026, 09:00 (RanknestAI was closed then)");
    assert.equal(new Date(n.due_at).toISOString(), iso(2026, 9, 19, 9));
  });

  it("no notification for a note deleted or ticked done meanwhile", async () => {
    const gone = await noteWithReminder(new Date(2026, 9, 19, 9, 0));
    await planner.deletePlannerItems([gone.item.id]);
    const done = await noteWithReminder(new Date(2026, 9, 19, 9, 0), "Ship it");
    await planner.patchPlannerItem(done.item.id, { done: true });
    await tickAt(new Date(2026, 9, 19, 9, 0, 10));
    assert.equal((await notifications()).length, 0);
    assert.match((await store.getSchedule(gone.reminder.id))!.lastResult!.summary, /Not reminded: its planner note was deleted/);
    assert.match((await store.getSchedule(done.reminder.id))!.lastResult!.summary, /already marked done/);
  });

  const ORIGIN = "http://127.0.0.1:7171";
  const get = (headers: Record<string, string> = {}) =>
    new NextRequest(`${ORIGIN}/api/notifications`, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "same-origin", ...headers } });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`${ORIGIN}/api/notifications`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
    });

  it("GET fires a due reminder and answers with it; POST marks it read; other pages are refused", async () => {
    await noteWithReminder(new Date(2026, 9, 19, 9, 0));
    clockMs = new Date(2026, 9, 19, 9, 0, 5).getTime();
    setToolServiceOverrides(current);
    const res = await route.GET(get());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = (await res.json()) as { notifications: { id: string; title: string; kind: string }[]; unread: number };
    assert.equal(body.unread, 1);
    assert.deepEqual(body.notifications.map((n) => [n.kind, n.title]), [["reminder", "Call Ana about the launch"]]);

    // Other pages may neither read nor mark them.
    assert.equal((await route.GET(get({ "sec-fetch-site": "cross-site" }))).status, 403);
    assert.equal((await route.GET(get({ origin: "https://evil.example" }))).status, 403);
    assert.equal((await route.GET(get({ host: "evil.example:7171" }))).status, 403);
    const id = body.notifications[0].id;
    assert.equal((await route.POST(post({ action: "read", ids: [id] }, { "sec-fetch-site": "cross-site", origin: "https://evil.example" }))).status, 403);
    assert.equal((await route.POST(post({ action: "read", ids: [id] }, { "content-type": "text/plain" }))).status, 403);
    assert.equal((await route.POST(post({ action: "nope", ids: [id] }))).status, 400);
    assert.equal(((await (await route.GET(get())).json()) as { unread: number }).unread, 1, "still unread");

    const read = await route.POST(post({ action: "read", ids: [id] }));
    assert.deepEqual(await read.json(), { ok: true, changed: 1 });
    const again = (await (await route.GET(get())).json()) as { notifications: unknown[]; unread: number };
    assert.deepEqual([again.notifications.length, again.unread], [0, 0]);
  });
});

describe("when the next run is", () => {
  /** Run `fn` with the process in `zone`; synchronous, so no other test runs in between. */
  function inZone(zone: string, fn: () => void) {
    const was = process.env.TZ;
    process.env.TZ = zone;
    try {
      fn();
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  }
  const at = (d: Date | null) => (d ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` : "none");

  it("keeps the wall clock across a spring-forward change (New York, 8 Mar 2026)", () => {
    inZone("America/New_York", () => {
      const daily = { every: "daily" as const, time: "09:00" };
      const before = new Date(2026, 2, 7, 9, 0);
      const next = nextRunAfter(daily, before)!;
      assert.equal(at(next), "2026-3-8 9:00", "09:00 local the next day");
      assert.equal(next.getTime() - before.getTime(), 23 * 3600_000, "a 23-hour day, not +24 h");
      // A time the clock skips runs at the first moment after the gap, once.
      const skipped = nextRunAfter({ every: "daily", time: "02:30" }, new Date(2026, 2, 7, 3, 0))!;
      assert.equal(at(skipped), "2026-3-8 3:30");
      assert.equal(at(nextRunAfter({ every: "daily", time: "02:30" }, skipped)), "2026-3-9 2:30");
    });
  });

  it("never runs twice in the repeated hour of a fall-back change (New York, 1 Nov 2026)", () => {
    inZone("America/New_York", () => {
      const c = { every: "daily" as const, time: "01:30" };
      const first = nextRunAfter(c, new Date(2026, 9, 31, 12, 0))!;
      assert.equal(at(first), "2026-11-1 1:30");
      // An hour later the wall clock reads 01:30 again; the next run is still tomorrow.
      const second = nextRunAfter(c, new Date(first.getTime() + 1))!;
      assert.equal(at(second), "2026-11-2 1:30");
      assert.equal(second.getTime() - first.getTime(), 25 * 3600_000, "a 25-hour day");
      const weekly = nextRunAfter({ every: "weekly", weekday: 1, time: "09:00" }, new Date(2026, 9, 26, 9, 0))!;
      assert.equal(at(weekly), "2026-11-2 9:00", "Monday 09:00 across the change");
    });
  });

  it("runs on a month's last day when it is shorter, and on 29 Feb in a leap year", () => {
    const monthly31 = { every: "monthly" as const, monthDay: 31, time: "09:00" };
    assert.equal(at(nextRunAfter(monthly31, new Date(2026, 0, 31, 10))), "2026-2-28 9:00");
    assert.equal(at(nextRunAfter(monthly31, new Date(2026, 1, 28, 10))), "2026-3-31 9:00");
    assert.equal(at(nextRunAfter(monthly31, new Date(2026, 2, 31, 10))), "2026-4-30 9:00");
    assert.equal(at(nextRunAfter({ every: "monthly", monthDay: 29, time: "09:00" }, new Date(2028, 0, 30))), "2028-2-29 9:00");
    assert.equal(at(nextRunAfter(monthly31, new Date(2026, 11, 31, 10))), "2027-1-31 9:00", "across the year end");
    assert.equal(at(nextRunAfter({ every: "monthly", monthDay: 1, time: "00:00" }, new Date(2026, 11, 31, 23, 59))), "2027-1-1 0:00");
  });

  it("weekly, once and the words a model writes", () => {
    assert.equal(at(nextRunAfter({ every: "weekly", weekday: 1, time: "09:00" }, new Date(2026, 9, 19, 9, 0))), "2026-10-26 9:00", "exactly at the run: the next week");
    assert.equal(at(nextRunAfter({ every: "weekly", weekday: 1, time: "09:00" }, new Date(2026, 9, 19, 8, 59))), "2026-10-19 9:00");
    assert.equal(at(nextRunAfter({ every: "once", date: "2026-10-20", time: "07:00" }, new Date(2026, 9, 19))), "2026-10-20 7:00");
    assert.equal(nextRunAfter({ every: "once", date: "2026-10-20", time: "07:00" }, new Date(2026, 9, 21)), null);
    assert.equal(nextRunAfter({ every: "weekly", weekday: 9, time: "09:00" }, new Date()), null, "a cadence that does not validate never runs");
    assert.deepEqual(cadenceWords("every Monday"), { every: "weekly", weekday: 1 });
    assert.deepEqual(cadenceWords("weekly on fri"), { every: "weekly", weekday: 5 });
    assert.deepEqual(cadenceWords("Mondays"), { every: "weekly", weekday: 1 });
    assert.deepEqual(cadenceWords("monthly on the 15th"), { every: "monthly", monthDay: 15 });
    assert.deepEqual(cadenceWords("every 1st of the month"), { every: "monthly", monthDay: 1 });
    assert.deepEqual(cadenceWords("every day"), { every: "daily" });
    assert.equal(cadenceWords("every blue moon"), null);
  });
});
