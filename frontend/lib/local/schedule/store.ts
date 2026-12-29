/**
 * Tables `local_schedules` (one row per business: its schedule) and `local_schedule_runs` (the ledger:
 * one row per scheduled run, with the runs it wrote and what they cost). lib/db/pg.ts creates both at
 * the end of its migrate; `ensureSchema` creates them too (idempotent), so a server that started before
 * they existed works without a restart.
 *
 * A schedule's due row is claimed with a compare-and-set on next_run (as lib/schedule/store does), so
 * two ticks can never start the same run. The ledger's `month` is the user's local month the run
 * started in: the cap is per business per calendar month.
 *
 * No foreign keys, as the other Local tables: a schedule whose business was deleted is dropped by the
 * runner when it next looks. Server-only.
 */

import { randomUUID } from "node:crypto";
import { pg, type Pg } from "@/lib/db/pg";
import { committedOf, storedSettings, type LedgerPart, type LedgerRow, type LedgerStatus, type LocalPause, type LocalSchedule, type LocalScheduleSettings } from "./types";

type Row = Record<string, unknown>;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" && v ? new Date(v).toISOString() : null);

const g = globalThis as typeof globalThis & { __rnLocalScheduleSchema?: Promise<void> | null };

/** Both tables and their indexes, unconditionally (idempotent). */
export async function ensureScheduleSchema(db: Pg): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS local_schedules (
      business_id TEXT PRIMARY KEY,
      enabled     BOOLEAN NOT NULL DEFAULT false,
      settings    JSONB NOT NULL DEFAULT '{}'::jsonb,
      anchor      TEXT,
      next_run    TIMESTAMPTZ,
      last_run    TIMESTAMPTZ,
      paused      JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );`);
  await db.query("CREATE INDEX IF NOT EXISTS idx_local_schedules_due ON local_schedules (enabled, next_run);");
  await db.query(`
    CREATE TABLE IF NOT EXISTS local_schedule_runs (
      id          TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      month       TEXT NOT NULL,
      trigger     TEXT NOT NULL DEFAULT 'schedule',
      status      TEXT NOT NULL,
      phase       TEXT NOT NULL DEFAULT 'finished',
      parts       JSONB NOT NULL DEFAULT '[]'::jsonb,
      quoted      DOUBLE PRECISION NOT NULL DEFAULT 0,
      cost        DOUBLE PRECISION,
      note        TEXT,
      due_at      TIMESTAMPTZ,
      started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ
    );`);
  await db.query("CREATE INDEX IF NOT EXISTS idx_local_schedule_runs_month ON local_schedule_runs (business_id, month, started_at DESC);");
}

/** The database, with the tables made once per process; null when it isn't available. */
async function db(): Promise<Pg | null> {
  const handle = await pg();
  if (!handle) return null;
  g.__rnLocalScheduleSchema ??= ensureScheduleSchema(handle).catch((err) => {
    g.__rnLocalScheduleSchema = null;
    throw err;
  });
  await g.__rnLocalScheduleSchema;
  return handle;
}

/* ───────────────────────────── schedules ───────────────────────────── */

function pauseOf(v: unknown): LocalPause | null {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (o?.by === "member") return { by: "member" };
  if (o?.by === "cap" && typeof o.until === "string") return { by: "cap", until: o.until };
  return null;
}

function toSchedule(r: Row): LocalSchedule {
  return {
    businessId: String(r.business_id),
    enabled: !!r.enabled,
    settings: storedSettings(r.settings),
    anchor: typeof r.anchor === "string" ? r.anchor : null,
    nextRun: iso(r.next_run),
    lastRun: iso(r.last_run),
    paused: pauseOf(r.paused),
    createdAt: iso(r.created_at) ?? "",
    updatedAt: iso(r.updated_at) ?? "",
  };
}

export async function getSchedule(businessId: string): Promise<LocalSchedule | null> {
  const d = await db();
  if (!d) return null;
  const { rows } = await d.query<Row>("SELECT * FROM local_schedules WHERE business_id=$1", [businessId]);
  return rows[0] ? toSchedule(rows[0]) : null;
}

/** Every business's schedule, on ones first. */
export async function listSchedules(): Promise<LocalSchedule[]> {
  const d = await db();
  if (!d) return [];
  const { rows } = await d.query<Row>("SELECT * FROM local_schedules ORDER BY enabled DESC, next_run ASC NULLS LAST, business_id");
  return rows.map(toSchedule);
}

export interface SchedulePatch {
  enabled?: boolean;
  settings?: LocalScheduleSettings;
  anchor?: string | null;
  nextRun?: Date | null;
  paused?: LocalPause | null;
}

/** Writes the fields given (a new business's row starts off, with the defaults). */
export async function saveSchedule(businessId: string, patch: SchedulePatch): Promise<LocalSchedule | null> {
  const d = await db();
  if (!d) return null;
  await d.query("INSERT INTO local_schedules (business_id) VALUES ($1) ON CONFLICT (business_id) DO NOTHING", [businessId]);
  const sets: string[] = [];
  const values: unknown[] = [businessId];
  const put = (sql: string, value: unknown, cast = "") => {
    values.push(value);
    sets.push(`${sql}=$${values.length}${cast}`);
  };
  if (patch.enabled !== undefined) put("enabled", patch.enabled);
  if (patch.settings !== undefined) put("settings", JSON.stringify(patch.settings), "::jsonb");
  if (patch.anchor !== undefined) put("anchor", patch.anchor);
  if (patch.nextRun !== undefined) put("next_run", patch.nextRun ? patch.nextRun.toISOString() : null);
  if (patch.paused !== undefined) put("paused", patch.paused ? JSON.stringify(patch.paused) : null, "::jsonb");
  if (!sets.length) return getSchedule(businessId);
  const { rows } = await d.query<Row>(`UPDATE local_schedules SET ${sets.join(", ")}, updated_at=now() WHERE business_id=$1 RETURNING *`, values);
  return rows[0] ? toSchedule(rows[0]) : null;
}

export async function deleteSchedule(businessId: string): Promise<void> {
  const d = await db();
  if (!d) return;
  await d.query("DELETE FROM local_schedules WHERE business_id=$1", [businessId]);
}

/**
 * Not paused: no pause, or a cap pause whose month is over (`at` is the SQL parameter holding now). A
 * user's pause holds until they resume it.
 */
const NOT_PAUSED = (at: string): string => `(paused IS NULL OR (paused->>'by' = 'cap' AND (paused->>'until')::timestamptz <= ${at}::timestamptz))`;

/** On schedules due at `now`, soonest first. A row with no cap is never due (the runner checks again). */
export async function dueSchedules(now: number, limit = 20): Promise<LocalSchedule[]> {
  const d = await db();
  if (!d) return [];
  const { rows } = await d.query<Row>(
    `SELECT * FROM local_schedules
     WHERE enabled AND next_run IS NOT NULL AND next_run <= $1 AND ${NOT_PAUSED("$1")}
       AND jsonb_typeof(settings->'capUsd') = 'number' AND (settings->>'capUsd')::float8 > 0
     ORDER BY next_run ASC LIMIT $2`,
    [new Date(now).toISOString(), limit],
  );
  return rows.map(toSchedule);
}

/**
 * Takes a due schedule for a run: only while its next_run is still the one the caller read. Moves
 * next_run to `next` (worked out from now), sets last_run and clears a cap pause whose month is over.
 * Null when another tick got there first, or it was turned off, paused or changed meanwhile.
 */
export async function claimSchedule(row: Pick<LocalSchedule, "businessId" | "nextRun">, claim: { now: number; next: Date | null }): Promise<LocalSchedule | null> {
  const d = await db();
  if (!d) return null;
  const { rows } = await d.query<Row>(
    `UPDATE local_schedules SET next_run=$3, last_run=$4, paused=NULL, updated_at=now()
     WHERE business_id=$1 AND enabled AND ${NOT_PAUSED("$4")} AND next_run IS NOT DISTINCT FROM $2::timestamptz
     RETURNING *`,
    [row.businessId, row.nextRun, claim.next ? claim.next.toISOString() : null, new Date(claim.now).toISOString()],
  );
  return rows[0] ? toSchedule(rows[0]) : null;
}

/* ───────────────────────────── the ledger ───────────────────────────── */

function partsOf(v: unknown): LedgerPart[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => ({
      kind: p.kind === "reviews" || p.kind === "ai" ? p.kind : "tracking",
      label: String(p.label ?? ""),
      quoted: typeof p.quoted === "number" ? p.quoted : 0,
      runIds: Array.isArray(p.runIds) ? p.runIds.filter((x): x is string => typeof x === "string") : [],
      outcome: (["quoted", "started", "joined", "skipped", "refused"] as const).find((o) => o === p.outcome) ?? "quoted",
      why: typeof p.why === "string" ? p.why : null,
      ...(p.costs && typeof p.costs === "object" && !Array.isArray(p.costs)
        ? { costs: Object.fromEntries(Object.entries(p.costs as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]))) }
        : {}),
    }));
}

function toLedger(r: Row): LedgerRow {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    month: String(r.month),
    trigger: r.trigger === "sample" ? "sample" : "schedule",
    status: String(r.status) as LedgerStatus,
    phase: r.phase === "ordering" || r.phase === "following" ? r.phase : "finished",
    parts: partsOf(r.parts),
    quoted: typeof r.quoted === "number" ? r.quoted : Number(r.quoted) || 0,
    cost: typeof r.cost === "number" ? r.cost : r.cost === null || r.cost === undefined ? null : Number(r.cost),
    note: typeof r.note === "string" ? r.note : null,
    dueAt: iso(r.due_at),
    startedAt: iso(r.started_at) ?? "",
    finishedAt: iso(r.finished_at),
  };
}

export interface NewLedger {
  businessId: string;
  month: string;
  trigger: LedgerRow["trigger"];
  status: LedgerStatus;
  phase: LedgerRow["phase"];
  parts: LedgerPart[];
  quoted: number;
  cost?: number | null;
  note?: string | null;
  dueAt: string | null;
  /** The services' clock: the month and start are the run's, not the database's. */
  at: number;
  finished?: boolean;
}

export async function addLedger(input: NewLedger): Promise<LedgerRow | null> {
  const d = await db();
  if (!d) return null;
  const at = new Date(input.at).toISOString();
  const { rows } = await d.query<Row>(
    `INSERT INTO local_schedule_runs (id, business_id, month, trigger, status, phase, parts, quoted, cost, note, due_at, started_at, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [
      randomUUID(),
      input.businessId,
      input.month,
      input.trigger,
      input.status,
      input.phase,
      JSON.stringify(input.parts),
      input.quoted,
      input.cost ?? null,
      input.note ?? null,
      input.dueAt,
      at,
      input.finished ? at : null,
    ],
  );
  return rows[0] ? toLedger(rows[0]) : null;
}

export async function updateLedger(
  id: string,
  patch: { status?: LedgerStatus; phase?: LedgerRow["phase"]; parts?: LedgerPart[]; quoted?: number; cost?: number | null; note?: string | null; finishedAt?: number },
): Promise<LedgerRow | null> {
  const d = await db();
  if (!d) return null;
  const sets: string[] = [];
  const values: unknown[] = [id];
  const put = (sql: string, value: unknown, cast = "") => {
    values.push(value);
    sets.push(`${sql}=$${values.length}${cast}`);
  };
  if (patch.status !== undefined) put("status", patch.status);
  if (patch.phase !== undefined) put("phase", patch.phase);
  if (patch.parts !== undefined) put("parts", JSON.stringify(patch.parts), "::jsonb");
  if (patch.quoted !== undefined) put("quoted", patch.quoted);
  if (patch.cost !== undefined) put("cost", patch.cost);
  if (patch.note !== undefined) put("note", patch.note);
  if (patch.finishedAt !== undefined) put("finished_at", new Date(patch.finishedAt).toISOString());
  if (!sets.length) return getLedger(id);
  const { rows } = await d.query<Row>(`UPDATE local_schedule_runs SET ${sets.join(", ")} WHERE id=$1 RETURNING *`, values);
  return rows[0] ? toLedger(rows[0]) : null;
}

export async function getLedger(id: string): Promise<LedgerRow | null> {
  const d = await db();
  if (!d) return null;
  const { rows } = await d.query<Row>("SELECT * FROM local_schedule_runs WHERE id=$1", [id]);
  return rows[0] ? toLedger(rows[0]) : null;
}

/** A business's scheduled runs, newest first. */
export async function listLedger(businessId: string, limit = 20): Promise<LedgerRow[]> {
  const d = await db();
  if (!d) return [];
  const { rows } = await d.query<Row>("SELECT * FROM local_schedule_runs WHERE business_id=$1 ORDER BY started_at DESC LIMIT $2", [businessId, Math.max(1, Math.min(200, limit))]);
  return rows.map(toLedger);
}

/** Ledger rows still running, of every business (after a restart, the runs it cut off). */
export async function runningLedgers(): Promise<LedgerRow[]> {
  const d = await db();
  if (!d) return [];
  const { rows } = await d.query<Row>("SELECT * FROM local_schedule_runs WHERE status='running' ORDER BY started_at");
  return rows.map(toLedger);
}

/**
 * What DataForSEO has reported so far for these runs, in all and per run. A deleted run reports nothing
 * here: the runner keeps the highest cost it saw for each run on the ledger row (LedgerPart.costs).
 */
export async function runsCost(ids: readonly string[]): Promise<{ cost: number; running: number; statuses: Record<string, string>; costs: Record<string, number> }> {
  const d = await db();
  if (!d || !ids.length) return { cost: 0, running: 0, statuses: {}, costs: {} };
  const { rows } = await d.query<Row>("SELECT id, status, cost FROM local_runs WHERE id = ANY($1::text[])", [[...ids]]);
  let cost = 0;
  let running = 0;
  const statuses: Record<string, string> = {};
  const costs: Record<string, number> = {};
  for (const r of rows) {
    const c = typeof r.cost === "number" ? r.cost : Number(r.cost) || 0;
    cost += c;
    if (r.status === "running") running++;
    statuses[String(r.id)] = String(r.status);
    costs[String(r.id)] = c;
  }
  return { cost: Math.round(cost * 1e6) / 1e6, running, statuses, costs };
}

/** True when the run belongs to a scheduled run that is still going (its cost isn't settled yet). */
export async function inRunningSchedule(runId: string): Promise<boolean> {
  const d = await db();
  if (!d) return false;
  const { rows } = await d.query<Row>(
    "SELECT 1 FROM local_schedule_runs r WHERE r.status = 'running' AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.parts) p WHERE p->'runIds' @> jsonb_build_array($1::text)) LIMIT 1",
    [runId],
  );
  return rows.length > 0;
}

/**
 * The month's scheduled spend for a business: each ledger row counted as types.committedOf says, with
 * a running row's runs read as they are now.
 */
export async function spentIn(businessId: string, month: string): Promise<{ spent: number; runs: number }> {
  const d = await db();
  if (!d) return { spent: 0, runs: 0 };
  const { rows } = await d.query<Row>("SELECT * FROM local_schedule_runs WHERE business_id=$1 AND month=$2", [businessId, month]);
  let spent = 0;
  let runs = 0;
  for (const row of rows.map(toLedger)) {
    let live = 0;
    if (row.status === "running" || row.status === "interrupted") live = (await runsCost(row.parts.flatMap((p) => p.runIds))).cost;
    spent += committedOf(row, live);
    if (row.status !== "skipped" && row.status !== "capped") runs++;
  }
  return { spent: Math.round(spent * 1e6) / 1e6, runs };
}

/** Removes a business's schedule and ledger (the business itself is gone). */
export async function forgetBusiness(businessId: string): Promise<void> {
  const d = await db();
  if (!d) return;
  await d.query("DELETE FROM local_schedules WHERE business_id=$1", [businessId]);
  await d.query("DELETE FROM local_schedule_runs WHERE business_id=$1", [businessId]);
}
