import type { MergedPrompt } from "@/lib/geo/visibility/mentions";

/**
 * The Timeline's weeks. A mention is in the week it was first seen, and only ever in one, so the
 * weeks, the earlier ones and those with no date add up to all of them. Pure, so it's tested
 * (__tests__/weeks.test.ts).
 */

export const WEEKS = 16;

export interface Week {
  /** Its Monday, as YYYY-MM-DD in the user's own time zone (as the table's dates are). */
  start: string;
  rows: MergedPrompt[];
  /** In the AI mentions database, whether or not your own checks found them too. */
  database: number;
  /** Only your own checks and searches found these. */
  own: number;
}

export interface Weeks {
  weeks: Week[];
  /** First seen before the first week. */
  earlier: number;
  /** With no date saved. */
  undated: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** The middle of a day, so a change of the clocks can't move it to another day. */
export const dayOfKey = (key: string): Date => {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
};

function mondayOf(d: Date): Date {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day;
}

/** The last `count` weeks, oldest first. */
export function weeksOf(rows: readonly MergedPrompt[], now: Date, count = WEEKS): Weeks {
  const last = mondayOf(now);
  const weeks = Array.from({ length: count }, (_, i): Week => {
    const start = new Date(last);
    start.setDate(start.getDate() - (count - 1 - i) * 7);
    return { start: dayKey(start), rows: [], database: 0, own: 0 };
  });
  const byStart = new Map(weeks.map((w) => [w.start, w]));
  let earlier = 0;
  let undated = 0;
  for (const row of rows) {
    const seen = row.firstFound ? new Date(row.firstFound) : null;
    if (!seen || Number.isNaN(seen.getTime())) {
      undated += 1;
      continue;
    }
    const start = dayKey(mondayOf(seen));
    // A date a little ahead of this computer's clock belongs to this week.
    const week = byStart.get(start) ?? (start > weeks[count - 1].start ? weeks[count - 1] : null);
    if (!week) {
      earlier += 1;
      continue;
    }
    week.rows.push(row);
    if (row.found === "check") week.own += 1;
    else week.database += 1;
  }
  return { weeks, earlier, undated };
}

/** A week's mentions by day, the newest day first. */
export function daysOf(rows: readonly MergedPrompt[]): { day: string; rows: MergedPrompt[] }[] {
  const days = new Map<string, MergedPrompt[]>();
  for (const row of rows) {
    const key = dayKey(new Date(row.firstFound!));
    const list = days.get(key);
    if (list) list.push(row);
    else days.set(key, [row]);
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => ({ day, rows: list }));
}

export interface ShareSlice {
  /** Null for the sites that share the last slice. */
  domain: string | null;
  isYou: boolean;
  share: number;
  /** Where the slice starts, as a part of the whole. */
  from: number;
}

/** The biggest shares, then everything else together, so the ring is always 100% and says what the table says. */
export function shareSlices(rows: readonly { domain: string; share: number; isYou: boolean }[], most = 5): ShareSlice[] {
  const out: ShareSlice[] = [];
  let from = 0;
  for (const r of rows.slice(0, most)) {
    if (r.share <= 0) continue;
    out.push({ domain: r.domain, isYou: r.isYou, share: r.share, from });
    from += r.share;
  }
  const rest = 1 - from;
  if (out.length && rest > 0.0005) out.push({ domain: null, isYou: false, share: rest, from });
  return out;
}
