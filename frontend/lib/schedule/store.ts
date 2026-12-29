/**
 * The `schedules` and `notifications` tables (lib/db/pg.ts creates both).
 *
 * A schedule is one row: what to run (kind + params), for which property (and so which Brain),
 * when (cadence + local time of day), the next and last run and what the last one did. A reminder
 * is a row of kind "reminder" with a one-time cadence, linked to the planner note it belongs to.
 * The ticker (./ticker) claims a due row with a compare-and-set on next_run, so two ticks can
 * never start the same run.
 *
 * A notification is one row the ticker writes when a reminder comes due or a scheduled task
 * finishes; the app shell polls the due, unread ones (GET /api/notifications) and marks them read
 * when the user dismisses or opens them. `dedupe_key` (schedule id + the run's due time) makes a
 * second write of the same event a no-op.
 *
 * Every function returns null (or an empty list) when the database is unavailable, like every
 * other store. Server-only.
 */

import { pg } from "@/lib/db/pg";
import { nextRunAfter, validCadence } from "./cadence";
import {
  isScheduleKind,
  type Cadence,
  type NotificationRecord,
  type ScheduleCreator,
  type ScheduleKind,
  type ScheduleParams,
  type ScheduleRecord,
  type ScheduleResult,
} from "./types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isScheduleUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/** Read-back text is bounded: a title, a body and a result line never carry a page's worth. */
const TITLE_MAX = 160;
const BODY_MAX = 600;
const SUMMARY_MAX = 300;

const clip = (v: unknown, max: number): string => {
  // eslint-disable-next-line no-control-regex
  const flat = String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trim()}…` : flat;
};

interface ScheduleRow {
  id: string;
  seq: number;
  property: string;
  scope: string;
  kind: string;
  params: Obj | null;
  cadence: string;
  weekday: number | null;
  month_day: number | null;
  once_date: string | null;
  time_of_day: string;
  next_run: Date | string | null;
  last_run: Date | string | null;
  last_result: Obj | null;
  enabled: boolean;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

const COLUMNS =
  "id, seq, property, scope, kind, params, cadence, weekday, month_day, once_date::text AS once_date, time_of_day, next_run, last_run, last_result, enabled, created_by, created_at, updated_at";

function toRecord(r: ScheduleRow): ScheduleRecord {
  const cadence: Cadence = { every: (r.cadence as Cadence["every"]) ?? "daily", time: r.time_of_day };
  if (r.weekday !== null) cadence.weekday = Number(r.weekday);
  if (r.month_day !== null) cadence.monthDay = Number(r.month_day);
  if (r.once_date) cadence.date = r.once_date;
  const last = isObj(r.last_result) ? (r.last_result as unknown as ScheduleResult) : null;
  return {
    id: r.id,
    seq: Number(r.seq),
    property: r.property,
    scope: r.scope ?? "",
    kind: (isScheduleKind(r.kind) ? r.kind : "reminder") as ScheduleKind,
    params: (isObj(r.params) ? r.params : {}) as ScheduleParams,
    cadence,
    nextRun: iso(r.next_run),
    lastRun: iso(r.last_run),
    lastResult: last,
    enabled: !!r.enabled,
    createdBy: r.created_by === "member" ? "member" : "chat",
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

export interface NewSchedule {
  property: string;
  scope: string;
  kind: ScheduleKind;
  params: ScheduleParams;
  cadence: Cadence;
  createdBy: ScheduleCreator;
  /** The first run; worked out from `now` when absent. */
  nextRun?: Date | null;
  /** The clock the first run is worked out from (tests pass their own). */
  now?: number;
}

/** Save a new schedule. Null without a database or with a cadence that never runs. */
export async function createSchedule(input: NewSchedule): Promise<ScheduleRecord | null> {
  if (!validCadence(input.cadence)) return null;
  const next = input.nextRun ?? nextRunAfter(input.cadence, input.now ?? Date.now());
  if (!next) return null;
  const db = await pg();
  if (!db) return null;
  const c = input.cadence;
  const { rows } = await db.query<ScheduleRow>(
    `INSERT INTO schedules (property, scope, kind, params, cadence, weekday, month_day, once_date, time_of_day, next_run, enabled, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::date, $9, $10, true, $11)
     RETURNING ${COLUMNS}`,
    [
      input.property,
      input.scope,
      input.kind,
      JSON.stringify(input.params ?? {}),
      c.every,
      c.every === "weekly" ? c.weekday : null,
      c.every === "monthly" ? c.monthDay : null,
      c.every === "once" ? c.date : null,
      c.time,
      next.toISOString(),
      input.createdBy,
    ],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Every schedule, or one Brain's (`scope`), soonest first; reminders included unless `tasksOnly`. */
export async function listSchedules(opts: { scope?: string; tasksOnly?: boolean; limit?: number } = {}): Promise<ScheduleRecord[] | null> {
  const db = await pg();
  if (!db) return null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.scope !== undefined) {
    params.push(opts.scope);
    where.push(`scope = $${params.length}`);
  }
  if (opts.tasksOnly) where.push("kind <> 'reminder'");
  params.push(Math.max(1, Math.min(1000, opts.limit ?? 500)));
  const { rows } = await db.query<ScheduleRow>(
    `SELECT ${COLUMNS} FROM schedules ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY enabled DESC, next_run ASC NULLS LAST, seq ASC LIMIT $${params.length}`,
    params,
  );
  return rows.map(toRecord);
}

/** One schedule by its uuid or its #number. */
export async function getSchedule(ref: string | number): Promise<ScheduleRecord | null> {
  const db = await pg();
  if (!db) return null;
  const text = String(ref ?? "").trim().replace(/^#/, "");
  let rows: ScheduleRow[] = [];
  if (isScheduleUuid(text)) rows = (await db.query<ScheduleRow>(`SELECT ${COLUMNS} FROM schedules WHERE id = $1`, [text])).rows;
  else if (/^\d{1,9}$/.test(text)) rows = (await db.query<ScheduleRow>(`SELECT ${COLUMNS} FROM schedules WHERE seq = $1`, [Number(text)])).rows;
  return rows[0] ? toRecord(rows[0]) : null;
}

/** The enabled schedule of this Brain that already does exactly this, if any (a retried call, a repeat ask). */
export async function findSameSchedule(input: Pick<NewSchedule, "scope" | "kind" | "params" | "cadence">): Promise<ScheduleRecord | null> {
  const list = await listSchedules({ scope: input.scope });
  if (!list) return null;
  const want = JSON.stringify(sortKeys(input.params));
  const c = input.cadence;
  return (
    list.find(
      (s) =>
        s.enabled &&
        s.kind === input.kind &&
        s.cadence.every === c.every &&
        s.cadence.time === c.time &&
        (s.cadence.weekday ?? null) === (c.every === "weekly" ? (c.weekday ?? null) : null) &&
        (s.cadence.monthDay ?? null) === (c.every === "monthly" ? (c.monthDay ?? null) : null) &&
        (s.cadence.date ?? null) === (c.every === "once" ? (c.date ?? null) : null) &&
        JSON.stringify(sortKeys(s.params)) === want,
    ) ?? null
  );
}

function sortKeys(o: Obj): Obj {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
}

export interface SchedulePatch {
  enabled?: boolean;
  cadence?: Cadence;
  params?: ScheduleParams;
  /** Set together with a cadence change or a resume: the next run worked out by the caller. */
  nextRun?: Date | null;
}

/** Change a schedule; returns it as saved, or null (no database, no such row). */
export async function updateSchedule(id: string, patch: SchedulePatch): Promise<ScheduleRecord | null> {
  if (!isScheduleUuid(id)) return null;
  const db = await pg();
  if (!db) return null;
  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.enabled !== undefined) set("enabled", patch.enabled);
  if (patch.params !== undefined) {
    params.push(JSON.stringify(patch.params));
    sets.push(`params = $${params.length}::jsonb`);
  }
  if (patch.cadence) {
    const c = patch.cadence;
    set("cadence", c.every);
    set("weekday", c.every === "weekly" ? c.weekday : null);
    set("month_day", c.every === "monthly" ? c.monthDay : null);
    params.push(c.every === "once" ? c.date : null);
    sets.push(`once_date = $${params.length}::date`);
    set("time_of_day", c.time);
  }
  if (patch.nextRun !== undefined) set("next_run", patch.nextRun ? patch.nextRun.toISOString() : null);
  if (!sets.length) return getSchedule(id);
  const { rows } = await db.query<ScheduleRow>(
    `UPDATE schedules SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
    params,
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Delete schedules by id; returns the ones that went. */
export async function deleteSchedules(ids: string[]): Promise<ScheduleRecord[] | null> {
  const wanted = [...new Set(ids.filter(isScheduleUuid))];
  const db = await pg();
  if (!db) return null;
  if (!wanted.length) return [];
  const { rows } = await db.query<ScheduleRow>(`DELETE FROM schedules WHERE id = ANY($1::uuid[]) RETURNING ${COLUMNS}`, [wanted]);
  return rows.map(toRecord);
}

/* ───────────────────────────── reminders on planner notes ───────────────────────────── */

/** A reminder for a planner note (or free-standing text) at `at`, one time. */
export async function addReminder(input: {
  property: string;
  scope: string;
  at: Date;
  text: string;
  itemId?: string | null;
  createdBy?: ScheduleCreator;
}): Promise<ScheduleRecord | null> {
  const pad = (n: number) => String(n).padStart(2, "0");
  const a = input.at;
  return createSchedule({
    property: input.property,
    scope: input.scope,
    kind: "reminder",
    params: { text: clip(input.text, TITLE_MAX), ...(input.itemId ? { itemId: input.itemId } : {}) },
    cadence: { every: "once", date: `${a.getFullYear()}-${pad(a.getMonth() + 1)}-${pad(a.getDate())}`, time: `${pad(a.getHours())}:${pad(a.getMinutes())}` },
    createdBy: input.createdBy ?? "chat",
    // The exact moment, seconds dropped: the cadence holds the wall clock it was set for.
    nextRun: new Date(a.getFullYear(), a.getMonth(), a.getDate(), a.getHours(), a.getMinutes()),
  });
}

/** The pending (enabled) reminders of a planner note. */
export async function remindersForItem(itemId: string): Promise<ScheduleRecord[] | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<ScheduleRow>(
    `SELECT ${COLUMNS} FROM schedules WHERE kind = 'reminder' AND enabled AND params->>'itemId' = $1 ORDER BY next_run ASC NULLS LAST`,
    [itemId],
  );
  return rows.map(toRecord);
}

/** Drop a planner note's pending reminders (it got a new one, or "none"). */
export async function clearRemindersForItem(itemId: string): Promise<number | null> {
  const db = await pg();
  if (!db) return null;
  const { rowCount } = await db.query("DELETE FROM schedules WHERE kind = 'reminder' AND enabled AND params->>'itemId' = $1", [itemId]);
  return rowCount;
}

/* ───────────────────────────── the ticker's side ───────────────────────────── */

/** Enabled rows due at `now`: reminders, or tasks (soonest first). */
export async function dueSchedules(now: number, which: "reminders" | "tasks", limit = 50): Promise<ScheduleRecord[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<ScheduleRow>(
    `SELECT ${COLUMNS} FROM schedules
     WHERE enabled AND next_run IS NOT NULL AND next_run <= $1 AND ${which === "reminders" ? "kind = 'reminder'" : "kind <> 'reminder'"}
     ORDER BY next_run ASC, seq ASC LIMIT $2`,
    [new Date(now).toISOString(), limit],
  );
  return rows.map(toRecord);
}

/**
 * Take a due row for a run: only while its next_run is still the one the caller read (another
 * tick that got there first moved it). Moves next_run to `next` (null: a one-time row that is
 * done), sets last_run and last_result, and turns a finished one-time row off. Returns the row
 * as claimed, or null when someone else claimed it.
 */
export async function claimRun(
  row: Pick<ScheduleRecord, "id" | "nextRun">,
  claim: { now: number; next: Date | null; result: ScheduleResult; disable?: boolean },
): Promise<ScheduleRecord | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<ScheduleRow>(
    `UPDATE schedules
     SET next_run = $3, last_run = $4, last_result = $5::jsonb, enabled = CASE WHEN $6 THEN false ELSE enabled END, updated_at = now()
     WHERE id = $1 AND enabled AND next_run IS NOT DISTINCT FROM $2::timestamptz
     RETURNING ${COLUMNS}`,
    [
      row.id,
      row.nextRun,
      claim.next ? claim.next.toISOString() : null,
      new Date(claim.now).toISOString(),
      JSON.stringify(claim.result),
      !!claim.disable,
    ],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Record what a run ended with; `retryAt` puts a run that could not start back in the queue. */
export async function finishRun(
  id: string,
  result: ScheduleResult,
  opts: { retryAt?: Date | null; disable?: boolean } = {},
): Promise<ScheduleRecord | null> {
  const db = await pg();
  if (!db) return null;
  const clean: ScheduleResult = { ...result, summary: clip(result.summary, SUMMARY_MAX) };
  const { rows } = await db.query<ScheduleRow>(
    `UPDATE schedules
     SET last_result = $2::jsonb,
         next_run = CASE WHEN $3::timestamptz IS NULL THEN next_run WHEN next_run IS NULL OR next_run > $3::timestamptz THEN $3::timestamptz ELSE next_run END,
         enabled = CASE WHEN $4 THEN false WHEN $3::timestamptz IS NOT NULL THEN true ELSE enabled END,
         updated_at = now()
     WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, JSON.stringify(clean), opts.retryAt ? opts.retryAt.toISOString() : null, !!opts.disable],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Rows whose last run says "running" — after a restart, runs the app was closed in the middle of. */
export async function runningSchedules(): Promise<ScheduleRecord[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<ScheduleRow>(`SELECT ${COLUMNS} FROM schedules WHERE last_result->>'status' = 'running'`);
  return rows.map(toRecord);
}

/* ───────────────────────────── notifications ───────────────────────────── */

interface NotificationRow {
  id: string;
  kind: string;
  tone: string;
  title: string;
  body: string;
  href: string | null;
  property: string | null;
  schedule_id: string | null;
  due_at: Date | string;
  created_at: Date | string;
  read_at: Date | string | null;
}

const N_COLUMNS = "id, kind, tone, title, body, href, property, schedule_id, due_at, created_at, read_at";

function toNotification(r: NotificationRow): NotificationRecord {
  return {
    id: r.id,
    kind: r.kind === "reminder" ? "reminder" : "task",
    tone: r.tone === "success" || r.tone === "error" ? r.tone : "info",
    title: r.title,
    body: r.body,
    href: r.href,
    property: r.property,
    scheduleId: r.schedule_id,
    dueAt: iso(r.due_at)!,
    createdAt: iso(r.created_at)!,
    readAt: iso(r.read_at),
  };
}

/**
 * Write a notification once: a second write with the same `dedupeKey` is a no-op and returns null.
 * Only in-app paths are kept as the link (`href`): anything else is dropped.
 */
export async function addNotification(input: {
  dedupeKey: string;
  kind: NotificationRecord["kind"];
  tone: NotificationRecord["tone"];
  title: string;
  body: string;
  href?: string | null;
  property?: string | null;
  scope?: string;
  scheduleId?: string | null;
  dueAt: Date;
}): Promise<NotificationRecord | null> {
  const db = await pg();
  if (!db) return null;
  const href = typeof input.href === "string" && /^\/(?!\/)[^\s\\]*$/.test(input.href) ? input.href.slice(0, 500) : null;
  const { rows } = await db.query<NotificationRow>(
    `INSERT INTO notifications (dedupe_key, kind, tone, title, body, href, property, scope, schedule_id, due_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING ${N_COLUMNS}`,
    [
      input.dedupeKey.slice(0, 200),
      input.kind,
      input.tone,
      clip(input.title, TITLE_MAX),
      clip(input.body, BODY_MAX),
      href,
      input.property ?? null,
      input.scope ?? "",
      isScheduleUuid(input.scheduleId) ? input.scheduleId : null,
      input.dueAt.toISOString(),
    ],
  );
  return rows[0] ? toNotification(rows[0]) : null;
}

/** Due (due_at ≤ now) and unread, newest first, with how many there are in all. */
export async function dueNotifications(now: number, limit = 20): Promise<{ notifications: NotificationRecord[]; unread: number } | null> {
  const db = await pg();
  if (!db) return null;
  const when = new Date(now).toISOString();
  const { rows } = await db.query<NotificationRow>(
    `SELECT ${N_COLUMNS} FROM notifications WHERE read_at IS NULL AND due_at <= $1 ORDER BY due_at DESC, created_at DESC LIMIT $2`,
    [when, Math.max(1, Math.min(100, limit))],
  );
  const count = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE read_at IS NULL AND due_at <= $1", [when]);
  return { notifications: rows.map(toNotification), unread: Number(count.rows[0]?.n ?? rows.length) };
}

/** Mark notifications read (dismissed or opened); returns how many changed. */
export async function markNotificationsRead(ids: string[], now: number): Promise<number | null> {
  const wanted = [...new Set(ids.filter(isScheduleUuid))].slice(0, 200);
  const db = await pg();
  if (!db) return null;
  if (!wanted.length) return 0;
  const { rowCount } = await db.query(
    "UPDATE notifications SET read_at = $2 WHERE id = ANY($1::uuid[]) AND read_at IS NULL",
    [wanted, new Date(now).toISOString()],
  );
  return rowCount;
}

/** Read notifications older than `days` go; unread ones stay until they are seen. */
export async function pruneNotifications(now: number, days = 30): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < $1", [new Date(now - days * 86_400_000).toISOString()]);
}
