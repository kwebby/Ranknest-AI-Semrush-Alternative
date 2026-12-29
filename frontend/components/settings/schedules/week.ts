import type { ScheduleRecord } from "@/lib/schedule/types";

/**
 * When schedules run, for the week calendar. Everything here is worked out from each schedule's own
 * cadence, in the computer's local time, like the rest of the page. Past runs aren't recorded one by
 * one (only the last one is), so a past time only means it was due then.
 */

export interface Occurrence {
  schedule: ScheduleRecord;
  at: Date;
  /** Its place when several are due around the same time: column `lane` of `lanes`. */
  lane: number;
  lanes: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD in local time. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The Sunday (local midnight) of the week `offset` weeks from the one `now` is in. */
export function weekStart(now: Date, offset = 0): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + offset * 7);
}

/** The seven days of a week. Built from the calendar, so a clock change can't skip or repeat one. */
export const weekDays = (start: Date): Date[] =>
  Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));

/** When `s` is due on `day`, or null when it isn't. Nothing is due before the schedule was made. */
export function dueOn(s: ScheduleRecord, day: Date): Date | null {
  const c = s.cadence;
  const [hour, minute] = c.time.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (c.every === "once") {
    const single = c.date ?? ((s.nextRun ?? s.lastRun) ? dayKey(new Date((s.nextRun ?? s.lastRun)!)) : null);
    if (single !== dayKey(day)) return null;
  } else if (c.every === "weekly") {
    if (day.getDay() !== (c.weekday ?? 1)) return null;
  } else if (c.every === "monthly") {
    const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
    if (day.getDate() !== Math.min(c.monthDay ?? 1, last)) return null;
  }
  const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  return c.every !== "once" && at.getTime() < Date.parse(s.createdAt) ? null : at;
}

/** Everything due on `day`, in order. Ones less than `gapMinutes` apart sit side by side. */
export function occurrences(schedules: readonly ScheduleRecord[], day: Date, gapMinutes: number): Occurrence[] {
  const due = schedules
    .map((schedule) => ({ schedule, at: dueOn(schedule, day) }))
    .filter((o): o is { schedule: ScheduleRecord; at: Date } => o.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.schedule.seq - b.schedule.seq);

  const out: Occurrence[] = [];
  let group: Occurrence[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const o of group) o.lanes = ends.length;
    out.push(...group);
    group = [];
    ends = [];
  };
  for (const o of due) {
    const start = o.at.getTime();
    if (group.length && ends.every((end) => end <= start)) close();
    const free = ends.findIndex((end) => end <= start);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = start + gapMinutes * 60_000;
    group.push({ ...o, lane, lanes: 1 });
  }
  close();
  return out;
}
