/**
 * Scheduled Local tracking: the one place paid work runs by itself. Per business, off by default: every week, every two
 * weeks or every month, it re-scans the tracked keywords ("Update all" at each keyword's last settings),
 * and, when the user ticks them, pulls only the new reviews and asks the tracked AI questions again,
 * under a monthly cap in USD the user types. A run that would pass the cap doesn't start, and the
 * schedule waits for the next month.
 *
 * This file holds the shapes and the pure rules (when it runs next, what counts against the cap, the
 * words), shared by the page, the API and the runner. Client-safe: no server imports.
 */

import { nextRunAfter } from "@/lib/schedule/cadence";
import type { Cadence } from "@/lib/schedule/types";

export type LocalEvery = "weekly" | "biweekly" | "monthly";
export type LocalSpeed = "standard" | "live";

export interface LocalScheduleSettings {
  /** Always on: the tracked keywords' map scans, each at its last settings. */
  tracking: true;
  /** Pull only the newest reviews (20), merged into what's there. Needs one earlier pull. */
  reviews: boolean;
  /** Ask every tracked AI question again, on the engines of the last AI check. */
  ai: boolean;
  every: LocalEvery;
  /** weekly / biweekly: 0 = Sunday … 6 = Saturday. */
  weekday: number;
  /** monthly: 1–28 (every month has it). */
  monthDay: number;
  /** Hour of the day on the user's clock, 0–23. */
  hour: number;
  /** Standard (queued, cheapest) or Live. Reviews use Priority for Live. */
  speed: LocalSpeed;
  /** The most scheduled runs may spend in one calendar month, in USD. Required to turn it on. */
  capUsd: number | null;
}

export const DEFAULT_SCHEDULE: LocalScheduleSettings = {
  tracking: true,
  reviews: false,
  ai: false,
  every: "weekly",
  weekday: 1,
  monthDay: 1,
  hour: 9,
  speed: "standard",
  capUsd: null,
};

/** The highest cap the page takes: a typo can't let a schedule spend hundreds by itself. */
export const MAX_CAP_USD = 200;
/** How many of the newest reviews a scheduled pull asks for (one of the Reviews page's "only new" choices). */
export const SCHEDULED_NEW_REVIEWS = 20;

/** Why it isn't running: the user paused it, or the cap stopped it until the month changes. */
export type LocalPause = { by: "member" } | { by: "cap"; until: string };

export interface LocalSchedule {
  businessId: string;
  enabled: boolean;
  settings: LocalScheduleSettings;
  /** Every two weeks: a day it runs on (YYYY-MM-DD), so the weeks keep alternating. */
  anchor: string | null;
  /** ISO; null while off or paused by the user. */
  nextRun: string | null;
  lastRun: string | null;
  paused: LocalPause | null;
  createdAt: string;
  updatedAt: string;
}

export type LedgerKind = "tracking" | "reviews" | "ai";

/**
 * One part of a scheduled run, as it went.
 *   quoted   priced, not ordered (the run stopped before: cap, balance)
 *   started  ordered; `runIds` are the runs it wrote
 *   joined   the same order was already running (a manual one): nothing bought twice
 *   skipped  nothing to order (no earlier pull, no questions, every keyword already scanning)
 *   refused  the route refused the order: nothing bought
 */
export interface LedgerPart {
  kind: LedgerKind;
  label: string;
  quoted: number;
  runIds: string[];
  outcome: "quoted" | "started" | "joined" | "skipped" | "refused";
  why: string | null;
  /** The highest cost each of its runs has reported, by run id: a run deleted later can't lower it. */
  costs?: Record<string, number>;
}

/**
 * running      ordering or waiting for its runs
 * done         every part ran
 * partial      some parts ran, some didn't (or some runs failed)
 * failed       nothing was bought (refused, balance too low)
 * capped       stopped by the monthly cap before anything was bought
 * skipped      nothing to run
 * interrupted  RanknestAI closed while it ordered: counted at its quoted price
 */
export type LedgerStatus = "running" | "done" | "partial" | "failed" | "capped" | "skipped" | "interrupted";

export interface LedgerRow {
  id: string;
  businessId: string;
  /** The user's local calendar month it started in, "YYYY-MM". */
  month: string;
  trigger: "schedule" | "sample";
  status: LedgerStatus;
  phase: "ordering" | "following" | "finished";
  parts: LedgerPart[];
  /** The quotes' total, USD. */
  quoted: number;
  /** What DataForSEO reported charging for its runs, USD; null until it finished. */
  cost: number | null;
  note: string | null;
  /** The time it was due (it may have run later, at the next launch). */
  dueAt: string | null;
  startedAt: string;
  finishedAt: string | null;
}

/** GET /api/local/schedule?business=… */
export interface ScheduleReply {
  schedule: LocalSchedule | null;
  month: { key: string; spent: number; cap: number | null; runs: number };
  runs: LedgerRow[];
  /** What can be included now. */
  can: { keywords: number; reviews: boolean; reviewsWhy: string | null; questions: number };
  /** The other businesses with a schedule on: how many, and their monthly caps added up. */
  others: { count: number; caps: number };
  /** Demo mode: the page offers "Run now", which makes the schedule due. The normal app has no such button. */
  sample: boolean;
}

/** GET /api/local/schedule?business=…&estimate=1 */
export interface ScheduleEstimate {
  parts: { kind: LedgerKind; label: string; price: number | null; why: string | null }[];
  /** One run at today's prices, USD. */
  perRun: number;
  /** Runs in a month: typical (average) and most. */
  runs: { typical: number; most: number };
  perMonth: { typical: number; most: number };
  checked: string | null;
}

/* ───────────────────────────── settings ───────────────────────────── */

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Rounded to the cent's hundredth, as prices are. */
export const roundCap = (n: number): number => Math.round(n * 10_000) / 10_000;

/** A cap as the user typed it ("5", "$5.50"), or null when it isn't one. */
export function capOf(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return roundCap(n);
}

/** Settings from a request body, checked, or what's wrong with them. */
export function settingsOf(input: unknown): LocalScheduleSettings | string {
  const o = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  if (!o) return "Send the schedule's settings.";
  const every = o.every === "biweekly" || o.every === "monthly" ? o.every : o.every === "weekly" ? "weekly" : null;
  if (!every) return "Choose how often: every week, every two weeks or every month.";
  const weekday = isInt(o.weekday, 0, 6) ? o.weekday : DEFAULT_SCHEDULE.weekday;
  const monthDay = isInt(o.monthDay, 1, 28) ? o.monthDay : null;
  if (every === "monthly" && monthDay === null) return "Choose a day of the month from 1 to 28.";
  if (!isInt(o.hour, 0, 23)) return "Choose an hour from 00 to 23.";
  const speed: LocalSpeed = o.speed === "live" ? "live" : "standard";
  let capUsd: number | null = null;
  if (o.capUsd !== null && o.capUsd !== undefined && o.capUsd !== "") {
    capUsd = capOf(o.capUsd);
    if (capUsd === null) return "The monthly cap must be an amount in USD above $0.";
    if (capUsd > MAX_CAP_USD) return `The monthly cap can be at most $${MAX_CAP_USD}.`;
  }
  return { tracking: true, reviews: o.reviews === true, ai: o.ai === true, every, weekday, monthDay: monthDay ?? DEFAULT_SCHEDULE.monthDay, hour: o.hour, speed, capUsd };
}

/** Stored settings, read back (anything missing or odd falls back to the defaults). */
export function storedSettings(v: unknown): LocalScheduleSettings {
  const s = settingsOf({ ...DEFAULT_SCHEDULE, ...(v && typeof v === "object" ? (v as Record<string, unknown>) : {}) });
  return typeof s === "string" ? { ...DEFAULT_SCHEDULE } : s;
}

/* ───────────────────────────── when ───────────────────────────── */

const pad = (n: number) => String(n).padStart(2, "0");
const clockOf = (hour: number) => `${pad(hour)}:00`;

/** The local YYYY-MM-DD of a moment. */
export const dayKeyOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Days between two local calendar days, whatever the clock changes in between. */
const dayNumber = (d: Date): number => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
const dayFromKey = (key: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/** The schedule's cadence in the app's schedule terms (weekly and monthly reuse lib/schedule/cadence). */
export function cadenceOf(s: Pick<LocalScheduleSettings, "every" | "weekday" | "monthDay" | "hour">): Cadence {
  return s.every === "monthly" ? { every: "monthly", monthDay: s.monthDay, time: clockOf(s.hour) } : { every: "weekly", weekday: s.weekday, time: clockOf(s.hour) };
}

/** Every two weeks starts from the first run after `now`: that day is the anchor the weeks alternate from. */
export function anchorFor(s: Pick<LocalScheduleSettings, "every" | "weekday" | "monthDay" | "hour">, now: Date | number): string | null {
  if (s.every !== "biweekly") return null;
  const first = nextRunAfter(cadenceOf(s), now);
  return first ? dayKeyOf(first) : null;
}

/**
 * The first run strictly after `after`, on the user's local clock. A run missed while the app was
 * closed runs once: the runner always asks from NOW, never from the run it replaces.
 */
export function nextLocalRun(s: Pick<LocalScheduleSettings, "every" | "weekday" | "monthDay" | "hour">, anchor: string | null, after: Date | number): Date | null {
  const c = cadenceOf(s);
  if (s.every !== "biweekly") return nextRunAfter(c, after);
  const base = anchor ? dayFromKey(anchor) : null;
  let from: Date | number = after;
  for (let i = 0; i < 3; i++) {
    const run = nextRunAfter(c, from);
    if (!run) return null;
    // No anchor yet (or one on another weekday): the first run is the anchor.
    if (!base || base.getDay() !== s.weekday) return run;
    const weeks = Math.round((dayNumber(run) - dayNumber(base)) / 7);
    if (((weeks % 2) + 2) % 2 === 0) return run;
    from = run;
  }
  return null;
}

/** "YYYY-MM" of the user's local month. */
export const monthKeyOf = (at: Date | number): string => {
  const d = at instanceof Date ? at : new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};

/** Local midnight on the 1st of the next month. */
export const nextMonthStart = (at: Date | number): Date => {
  const d = at instanceof Date ? at : new Date(at);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0);
};

/** How many runs fall in a month: on average, and at most. */
export function runsPerMonth(every: LocalEvery): { typical: number; most: number } {
  if (every === "weekly") return { typical: 4.35, most: 5 };
  if (every === "biweekly") return { typical: 2.17, most: 3 };
  return { typical: 1, most: 1 };
}

/* ───────────────────────────── the cap ───────────────────────────── */

/**
 * What a ledger row counts against the month's cap:
 *  - finished (done, partial, failed): what DataForSEO reported for its runs (0 when nothing was bought);
 *  - running or interrupted: the larger of its quote and what its runs report so far, so work still
 *    being collected, or an order a restart cut off, is never counted at less than it may cost;
 *  - capped or skipped: nothing was bought.
 * `live` is the runs' cost so far, for a row still running.
 */
export function committedOf(row: Pick<LedgerRow, "status" | "quoted" | "cost">, live = 0): number {
  if (row.status === "capped" || row.status === "skipped") return 0;
  if (row.status === "running" || row.status === "interrupted") return Math.max(row.quoted || 0, row.cost ?? 0, live || 0);
  return Math.max(0, row.cost ?? 0);
}

/** The month's scheduled spend: the sum of what each row counts. */
export const monthSpent = (rows: readonly (Pick<LedgerRow, "status" | "quoted" | "cost"> & { live?: number })[]): number =>
  roundCap(rows.reduce((t, r) => t + committedOf(r, r.live ?? 0), 0));

/**
 * May a run priced `price` start, with `spent` used of `cap` this month? Never without a cap, and
 * never when it would pass it. `left` is what the run may approve.
 */
export function capAllows(cap: number | null | undefined, spent: number, price: number): { ok: boolean; left: number } {
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) return { ok: false, left: 0 };
  const left = roundCap(Math.max(0, cap - Math.max(0, spent)));
  return { ok: Number.isFinite(price) && price >= 0 && price <= left + 1e-9, left };
}

/* ───────────────────────────── words ───────────────────────────── */

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const ordinal = (n: number): string => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
};

/** "Every Monday at 09:00", "Every other Monday at 09:00", "Monthly on the 1st at 09:00". */
export function describeWhen(s: Pick<LocalScheduleSettings, "every" | "weekday" | "monthDay" | "hour">): string {
  if (s.every === "monthly") return `Monthly on the ${ordinal(s.monthDay)} at ${clockOf(s.hour)}`;
  return `${s.every === "biweekly" ? "Every other" : "Every"} ${WEEKDAYS[s.weekday] ?? "Monday"} at ${clockOf(s.hour)}`;
}

/** "map scans of your tracked keywords, the new reviews and your AI questions". */
export function describeWhat(s: Pick<LocalScheduleSettings, "reviews" | "ai">): string {
  const parts = ["map scans of your tracked keywords"];
  if (s.reviews) parts.push("the new reviews");
  if (s.ai) parts.push("your AI questions");
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "Mon 7 Dec, 09:00" (the year only when it isn't this one). */
export function shortWhen(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  const year = d.getFullYear() !== new Date(now).getFullYear() ? ` ${d.getFullYear()}` : "";
  return `${DOW[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${year}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "1 Jan" for the day a cap pause ends. */
export function dayWords(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : "—";
}

export const LEDGER_WORD: Record<LedgerStatus, string> = {
  running: "Running",
  done: "Done",
  partial: "Partly done",
  failed: "Didn't run",
  capped: "Stopped by the cap",
  skipped: "Nothing to run",
  interrupted: "Cut off",
};

export const KIND_WORD: Record<LedgerKind, string> = { tracking: "Map scans", reviews: "New reviews", ai: "AI questions" };

/** A cap as the user typed it: "$5.00", "$0.20" (whole cents get two decimals; anything finer keeps its digits). */
export const capText = (n: number): string => (Number.isInteger(Math.round(n * 1e6) / 1e4) ? `$${n.toFixed(2)}` : usdText(n));

/** "$0.098" style, as the Local pages write prices ("$0.00" for nothing). */
export const usdText = (n: number): string => (n === 0 ? "$0.00" : `$${n < 0.01 ? n.toFixed(4) : n < 1 ? n.toFixed(3) : n.toFixed(2)}`);
