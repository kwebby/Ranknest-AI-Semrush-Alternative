/**
 * When a schedule runs next — on the user's LOCAL clock, because "every Monday at 09:00" means
 * 09:00 on their wall clock, before and after a daylight-saving change alike. The server runs on
 * the user's machine, so the process's time zone is theirs.
 *
 * Every time is built with the local Date constructor (new Date(y, m, d, h, min)), never by adding
 * 24 hours: the day a clock springs forward is 23 hours long, and "+24 h" would drift the run to
 * 10:00. A wall time the clock skips (02:30 on a spring-forward night) is what the Date
 * constructor makes of it, the first moment after the gap (03:30); a wall time that happens twice
 * (01:30 on a fall-back night) is the first of the two, and the next run is always strictly after
 * the one before, so it never runs twice in that repeated hour.
 *
 * A missed run (the app was closed) runs once, not once per missed day: the next run is worked out
 * from NOW, never from the run it replaces.
 *
 * Client-safe and pure.
 */

import type { Cadence } from "./types";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isClock = (v: unknown): v is string => typeof v === "string" && TIME_RE.test(v);

/** A YYYY-MM-DD that is a real calendar day, as a local midnight; null otherwise. */
export function localDay(key: string | null | undefined): Date | null {
  const m = DAY_RE.exec(String(key ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The local YYYY-MM-DD of a moment. */
export const localKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "HH:MM" of a moment, local. */
export const localClock = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** The wall-clock moment `time` on the local calendar day (y, m, d). */
function at(y: number, m: number, d: number, time: string): Date {
  const [h, min] = time.split(":").map(Number);
  return new Date(y, m, d, h, min, 0, 0);
}

const daysIn = (y: number, m: number): number => new Date(y, m + 1, 0).getDate();

/** True when the cadence's fields are complete and in range. */
export function validCadence(c: Cadence): boolean {
  if (!isClock(c.time)) return false;
  if (c.every === "daily") return true;
  if (c.every === "weekly") return Number.isInteger(c.weekday) && c.weekday! >= 0 && c.weekday! <= 6;
  if (c.every === "monthly") return Number.isInteger(c.monthDay) && c.monthDay! >= 1 && c.monthDay! <= 31;
  if (c.every === "once") return !!localDay(c.date);
  return false;
}

/**
 * The first run strictly after `after`, or null when there is none (a one-time schedule whose
 * moment has passed, or a cadence that does not validate).
 */
export function nextRunAfter(c: Cadence, after: Date | number): Date | null {
  if (!validCadence(c)) return null;
  const from = after instanceof Date ? after : new Date(after);
  const t = from.getTime();
  const y = from.getFullYear();
  const m = from.getMonth();
  const d = from.getDate();

  if (c.every === "once") {
    const day = localDay(c.date)!;
    const run = at(day.getFullYear(), day.getMonth(), day.getDate(), c.time);
    return run.getTime() > t ? run : null;
  }
  if (c.every === "daily") {
    for (let i = 0; i <= 2; i++) {
      const run = at(y, m, d + i, c.time);
      if (run.getTime() > t) return run;
    }
    return null;
  }
  if (c.every === "weekly") {
    for (let i = 0; i <= 8; i++) {
      const day = new Date(y, m, d + i);
      if (day.getDay() !== c.weekday) continue;
      const run = at(day.getFullYear(), day.getMonth(), day.getDate(), c.time);
      if (run.getTime() > t) return run;
    }
    return null;
  }
  // monthly: the chosen day, or the month's last day when it is shorter (the 31st in April is the 30th).
  for (let i = 0; i <= 2; i++) {
    const year = y + Math.floor((m + i) / 12);
    const month = (m + i) % 12;
    const run = at(year, month, Math.min(c.monthDay!, daysIn(year, month)), c.time);
    if (run.getTime() > t) return run;
  }
  return null;
}

/* ───────────────────────────── reading what the model wrote ───────────────────────────── */

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** A weekday by name ("Mon", "mondays") or number (0 = Sunday … 6; 7 = Sunday too), else null. */
export function weekdayOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 7) return value % 7;
  const text = String(value ?? "").trim().toLowerCase().replace(/s$/, "");
  if (/^\d$/.test(text)) return weekdayOf(Number(text));
  if (text.length < 3) return null;
  const i = WEEKDAYS.findIndex((w) => w.startsWith(text));
  return i >= 0 ? i : null;
}

/**
 * The shape of "daily" / "every monday" / "weekly on fri" / "monthly on the 15th" / "once" /
 * "every 1st of the month" as the model may write it in `cadence`. The day itself may also come in
 * its own argument (weekday, day_of_month, date), which wins. Null when it is none of these.
 */
export function cadenceWords(value: unknown): { every: Cadence["every"]; weekday?: number; monthDay?: number } | null {
  const text = String(value ?? "")
    .toLowerCase()
    .replace(/[.,!]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (/^(daily|every ?day|each day|every morning|every evening|nightly)$/.test(text)) return { every: "daily" };
  if (/^(once|one time|one-time|one off|one-off|single)$/.test(text)) return { every: "once" };
  const weekly = /^(?:weekly|every week|each week)(?: on)?(?: (?:a |the )?([a-z]+))?$/.exec(text);
  if (weekly) {
    if (!weekly[1]) return { every: "weekly" };
    const wd = weekdayOf(weekly[1]);
    return wd === null ? null : { every: "weekly", weekday: wd };
  }
  const every = /^(?:every|each|on) ([a-z]+)$/.exec(text) ?? /^([a-z]+days)$/.exec(text);
  if (every) {
    const wd = weekdayOf(every[1]);
    if (wd !== null) return { every: "weekly", weekday: wd };
  }
  const monthly = /^(?:monthly|every month|each month)(?: on)?(?: the)?(?: (\d{1,2})(?:st|nd|rd|th)?)?(?: of the month)?$/.exec(text);
  if (monthly) return monthly[1] ? { every: "monthly", monthDay: Number(monthly[1]) } : { every: "monthly" };
  const nth = /^(?:every|each|on)? ?(?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: (?:day )?of (?:the|each|every) month)$/.exec(text);
  if (nth) return { every: "monthly", monthDay: Number(nth[1]) };
  return null;
}
