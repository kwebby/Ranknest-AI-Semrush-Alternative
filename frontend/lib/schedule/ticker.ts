/**
 * The one in-process ticker for scheduled tasks and reminders.
 *
 * Like the backup and llms.txt schedulers (lib/backup/scheduler.ts, lib/llms/scheduler.ts) this is
 * an app on the user's own computer, with no always-on server: work runs only while RanknestAI is open. Unlike them it
 * is armed at server start (frontend/instrumentation.ts), and again by GET /api/notifications,
 * which the app shell polls from every page — whichever comes first; the second is a no-op. The
 * llms.txt schedule was armed only once its screen opened, so a user who never opened it never
 * got a refresh.
 *
 * Every minute, single-flight (a tick still working makes the next one wait for it and return):
 *  1. a row whose last run says "running" but that no run in THIS process owns was cut off by a
 *     quit or a restart: it is marked "interrupted", and the user is told;
 *  2. every due reminder raises its notification (once: the claim on next_run and the
 *     notification's dedupe key both hold that), unless its planner note was deleted or ticked done;
 *  3. one due task starts, if none is running: heavy crawls one after another, never several at
 *     once on a launch that catches up. Its next run is worked out from NOW (lib/schedule/cadence),
 *     so a week the app was closed costs one catch-up run, not seven. It runs in the background
 *     (not inside the tick), and when it ends its result is recorded and a notification raised. A
 *     task that could not start (another backup running) is tried again ten minutes later.
 *  4. due Local tracking schedules start (lib/local/schedule/runner): the only scheduled work that
 *     spends, each under the monthly cap the user set, the same way (one catch-up run at most).
 *
 * The clock is services().now(), so tests drive it without waiting. Heavy modules (the services
 * table, the task runners) are imported at the first tick, never when the server boots.
 *
 * Server-only.
 */

import type { ScheduleRecord } from "./types";

const MINUTE_MS = 60_000;
/** The first tick after the server starts: late enough not to compete with the first paint. */
const FIRST_TICK_MS = 20_000;
/** A task that could not start (busy) is tried again this much later. */
const RETRY_BUSY_MS = 10 * MINUTE_MS;
/** A reminder this late was missed while the app was closed: the notification says when it was due. */
const LATE_MS = 5 * MINUTE_MS;

export interface TickReport {
  /** Reminders that raised a notification. */
  reminders: number;
  /** The task started, if any. */
  started: string | null;
  /** Rows found cut off by a quit or a restart. */
  interrupted: number;
  /** True when another tick was already working (this one waited for it and did nothing). */
  busy?: boolean;
  /** Local tracking schedules (lib/local/schedule/runner): runs started, and runs a restart cut off picked up. */
  local?: { started: string[]; resumed: number };
}

interface TickerState {
  armed?: boolean;
  inflight?: Promise<TickReport> | null;
  /** Tasks running in this process, by schedule id. */
  running: Map<string, Promise<void>>;
  lastPrune?: number;
}

/** On globalThis: Next can evaluate this module once per route bundle (and instrumentation's). */
const g = globalThis as typeof globalThis & { __rnScheduleTicker?: TickerState };
function state(): TickerState {
  return (g.__rnScheduleTicker ??= { running: new Map() });
}

type Store = typeof import("./store");
type Services = ReturnType<typeof import("@/lib/ai/tools/services").services>;

const isoOf = (ms: number) => new Date(ms).toISOString();
const pad = (n: number) => String(n).padStart(2, "0");
const clockOf = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * One pass. Safe to call at any time and from anywhere; overlapping calls wait for the one in
 * flight and return `busy`. `tasks: false` (the notifications route) fires reminders only.
 */
export async function tick(opts: { tasks?: boolean } = {}): Promise<TickReport> {
  const st = state();
  if (st.inflight) {
    await st.inflight.catch(() => undefined);
    return { reminders: 0, started: null, interrupted: 0, busy: true };
  }
  const pass = runTick(opts.tasks !== false);
  st.inflight = pass;
  try {
    return await pass;
  } finally {
    st.inflight = null;
  }
}

async function runTick(tasks: boolean): Promise<TickReport> {
  const [{ services }, store] = await Promise.all([import("@/lib/ai/tools/services"), import("./store")]);
  const svc = services();
  const now = svc.now();
  const report: TickReport = { reminders: 0, started: null, interrupted: 0 };
  report.interrupted = await sweepInterrupted(store, now);
  report.reminders = await fireReminders(store, svc, now);
  if (tasks) report.started = await startDueTask(store, now);
  // The user's Local tracking schedules: the one kind that spends, under the monthly cap each one
  // carries (lib/local/schedule). Full ticks only, like the tasks; it never throws.
  if (tasks) {
    report.local = await import("@/lib/local/schedule/runner")
      .then((m) => m.tickLocalSchedules(now))
      .catch(() => ({ started: [], resumed: 0 }));
  }
  const st = state();
  if (!st.lastPrune || now - st.lastPrune > 60 * MINUTE_MS) {
    st.lastPrune = now;
    await store.pruneNotifications(now).catch(() => undefined);
  }
  return report;
}

/** Rows left "running" by a run this process does not own: the app quit (or restarted) under it. */
async function sweepInterrupted(store: Store, now: number): Promise<number> {
  const st = state();
  let n = 0;
  for (const row of await store.runningSchedules()) {
    if (st.running.has(row.id)) continue;
    const { taskTitle } = await import("./types");
    const summary = "RanknestAI was closed or restarted while this ran, so it did not finish. It runs again at its next time.";
    await store.finishRun(row.id, { status: "interrupted", at: isoOf(now), summary }, { disable: row.cadence.every === "once" });
    await store.addNotification({
      dedupeKey: `interrupted:${row.id}:${row.lastRun ?? ""}`,
      kind: "task",
      tone: "error",
      title: `${taskTitle(row.kind, row.property)} did not finish`,
      body: summary,
      href: "/settings/schedules",
      property: row.property,
      scope: row.scope,
      scheduleId: row.id,
      dueAt: new Date(now),
    });
    n++;
  }
  return n;
}

const nodeData = (item: { data: Record<string, unknown> }): Record<string, unknown> =>
  item.data.data && typeof item.data.data === "object" ? (item.data.data as Record<string, unknown>) : {};

/** Every due reminder: one notification each, then the row is done. */
async function fireReminders(store: Store, svc: Services, now: number): Promise<number> {
  const due = await store.dueSchedules(now, "reminders");
  if (!due.length) return 0;
  const [{ noteTitle, plannerHref }, { whenLabel }] = await Promise.all([import("@/lib/planner/types"), import("./types")]);
  let fired = 0;
  for (const row of due) {
    // Claimed as done and switched off in one statement: a reminder is never left "running" for
    // the interrupted sweep to report as a failed task.
    const claimed = await store.claimRun(row, { now, next: null, result: { status: "done", at: isoOf(now), summary: "Reminded." }, disable: true });
    if (!claimed) continue;
    let text = String(row.params.text ?? "").trim();
    let href = row.cadence.date ? plannerHref("day", row.cadence.date) : "/dashboard/planner";
    let skip = "";
    const itemId = typeof row.params.itemId === "string" ? row.params.itemId : "";
    if (itemId) {
      // The note as it is now: its current words, and its current day (it may have been moved).
      const item = await svc.plannerItem(itemId).catch(() => null);
      if (!item) skip = "its planner note was deleted";
      else {
        const d = nodeData(item);
        if (d.done === true) skip = "its planner note was already marked done";
        const words = noteTitle(typeof d.markdown === "string" ? d.markdown : "", 160);
        if (words) text = words;
        const day = item.page.startsWith("day:") ? item.page.slice(4) : item.day;
        if (day) href = plannerHref("day", day, itemId);
      }
    }
    if (skip) {
      await store.finishRun(row.id, { status: "skipped", at: isoOf(now), summary: `Not reminded: ${skip}.` }, { disable: true });
      continue;
    }
    const dueAt = row.nextRun ? Date.parse(row.nextRun) : now;
    const late = now - dueAt > LATE_MS;
    await store.addNotification({
      dedupeKey: `reminder:${row.id}:${row.nextRun ?? ""}`,
      kind: "reminder",
      tone: "info",
      title: text || "Reminder",
      body: `Reminder for ${whenLabel(dueAt)}${late ? " (RanknestAI was closed then)" : ""}`,
      href,
      property: row.property,
      scope: row.scope,
      scheduleId: row.id,
      dueAt: new Date(dueAt),
    });
    if (late) {
      await store.finishRun(row.id, { status: "done", at: isoOf(now), summary: `Reminded at ${whenLabel(now)}: it came due while RanknestAI was closed.` }, { disable: true });
    }
    fired++;
  }
  return fired;
}

/** Start the earliest due task, unless one is already running. Returns its id. */
async function startDueTask(store: Store, now: number): Promise<string | null> {
  const st = state();
  if (st.running.size) return null;
  const { nextRunAfter } = await import("./cadence");
  for (const row of await store.dueSchedules(now, "tasks", 10)) {
    // From NOW, not from the run it replaces: a run missed while the app was closed runs once.
    const next = row.cadence.every === "once" ? null : nextRunAfter(row.cadence, now);
    const claimed = await store.claimRun(row, { now, next, result: { status: "running", at: isoOf(now), summary: "Running…" } });
    if (!claimed) continue;
    // Set before anything else awaits: the next tick's sweep must see this run as owned.
    const run = followRun(store, claimed, row.nextRun).finally(() => st.running.delete(row.id));
    st.running.set(row.id, run);
    return row.id;
  }
  return null;
}

async function followRun(store: Store, row: ScheduleRecord, dueAt: string | null): Promise<void> {
  try {
    const [{ runScheduledTask }, { services }, { taskTitle }] = await Promise.all([
      import("./tasks"),
      import("@/lib/ai/tools/services"),
      import("./types"),
    ]);
    const outcome = await runScheduledTask(row);
    const end = services().now();
    if (outcome.status === "busy") {
      const retry = end + RETRY_BUSY_MS;
      await store.finishRun(row.id, { status: "waiting", at: isoOf(end), summary: `${outcome.summary} Trying again at ${clockOf(retry)}.` }, { retryAt: new Date(retry) });
      return;
    }
    await store.finishRun(
      row.id,
      { status: outcome.status, at: isoOf(end), summary: outcome.summary, ...(outcome.href ? { href: outcome.href } : {}) },
      { disable: row.cadence.every === "once" },
    );
    await store.addNotification({
      dedupeKey: `task:${row.id}:${dueAt ?? ""}`,
      kind: "task",
      tone: outcome.status === "done" ? "success" : "error",
      title: `${taskTitle(row.kind, row.property)} ${outcome.status === "done" ? "finished" : "failed"}`,
      body: outcome.summary,
      href: outcome.href ?? "/settings/schedules",
      property: row.property,
      scope: row.scope,
      scheduleId: row.id,
      dueAt: new Date(end),
    });
  } catch (err) {
    console.error("[schedule] a scheduled run could not be recorded:", String((err as Error)?.message ?? err).slice(0, 200));
  }
}

/** Wait for every task this process is running (tests; a clean shutdown). */
export async function settleRunningTasks(): Promise<void> {
  await Promise.all([...state().running.values()].map((p) => p.catch(() => undefined)));
}

/** Arm the ticker once per server process. */
export function ensureScheduleTicker(): void {
  const st = state();
  if (st.armed) return;
  st.armed = true;
  const run = () =>
    void tick().catch((err) => console.error("[schedule] tick failed:", String((err as Error)?.message ?? err).slice(0, 200)));
  const first = setTimeout(run, FIRST_TICK_MS);
  first.unref?.();
  const timer = setInterval(run, MINUTE_MS);
  // Never hold the process open for this.
  timer.unref?.();
  console.log("[schedule] ticker armed: first check in 20 s, then every minute");
}
