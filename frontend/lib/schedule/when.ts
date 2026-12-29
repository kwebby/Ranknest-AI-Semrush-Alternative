/**
 * A reminder's moment as the model writes it — "09:00", "9am", "tomorrow 9am", "Friday at 15:00",
 * "in 30 minutes", "2026-10-16T09:00" — on the user's LOCAL clock (the server runs on their
 * machine). Day words are read by the planner's own resolveDay and times by its parseTime, passed
 * in, so "Friday" means the same day to a reminder as to the note it sits on.
 *
 * Pure (the clock and the readers are arguments).
 */

export interface WhenDeps {
  /** The moment "now" is (services().now()). */
  now: Date;
  /** The day a bare time belongs to (a note's day; remind_me's `day`), YYYY-MM-DD; else today. */
  day?: string | null;
  /** A bare time already gone today means tomorrow (remind_me with no day: "remind me at 9"). */
  roll?: boolean;
  resolveDay: (value: unknown, today: Date) => string | null;
  parseTime: (value: unknown) => string | null | undefined;
}

export type When = { at: Date } | { error: string };

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

function onDay(day: string, clock: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!m || !t) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2]), 0, 0);
}

const localKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The moment `value` names, or why it cannot be read. Seconds are dropped. */
export function parseWhen(value: unknown, deps: WhenDeps): When {
  const raw = String(value ?? "")
    .trim()
    .replace(/[.,!]+$/g, "");
  const text = raw.toLowerCase().replace(/\s+/g, " ");
  if (!text) return { error: "no time was given" };
  const today = new Date(deps.now.getFullYear(), deps.now.getMonth(), deps.now.getDate());

  // An ISO moment: with a zone it is that instant; without one, that wall time here.
  const iso = /^(\d{4}-\d{2}-\d{2})[t ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (iso) {
    if (iso[4]) {
      const at = new Date(raw);
      return Number.isFinite(at.getTime()) ? { at: new Date(Math.floor(at.getTime() / 60_000) * 60_000) } : { error: `"${raw}" is not a time I can read` };
    }
    const at = onDay(iso[1], `${iso[2].padStart(2, "0")}:${iso[3]}`);
    return at && Number.isFinite(at.getTime()) ? { at } : { error: `"${raw}" is not a time I can read` };
  }

  // "in 30 minutes", "in 2 hours", "in 1 day".
  const rel = /^in (\d{1,4}) ?(minutes?|mins?|m|hours?|hrs?|h|days?|d)$/.exec(text);
  if (rel) {
    const unit = rel[2].startsWith("d") ? "d" : rel[2].startsWith("h") ? "h" : "m";
    const at = new Date(deps.now.getTime() + Number(rel[1]) * UNIT_MS[unit]);
    return { at: new Date(Math.ceil(at.getTime() / 60_000) * 60_000) };
  }

  // A time, with a day before or after it ("tomorrow 9am", "9am tomorrow", "friday at 15:00").
  const timeWord = "(noon|midday|\\d{1,2}(?:[:.]\\d{2})?\\s?(?:am|pm)?)";
  let dayPart: string | null = null;
  let timePart: string | null = null;
  const alone = new RegExp(`^(?:at )?${timeWord}$`).exec(text);
  const after = new RegExp(`^(.+?)(?: at)? ${timeWord}$`).exec(text);
  const before = new RegExp(`^(?:at )?${timeWord} (?:on )?(.+)$`).exec(text);
  if (alone) timePart = alone[1];
  else if (after && deps.resolveDay(after[1], today)) [dayPart, timePart] = [after[1], after[2]];
  else if (before && deps.resolveDay(before[2], today)) [timePart, dayPart] = [before[1], before[2]];
  else return { error: `"${raw}" is not a time I can read — give HH:MM, "tomorrow 9am", "Friday 15:00" or "in 30 minutes"` };

  const clock = timePart === "noon" || timePart === "midday" ? "12:00" : deps.parseTime(timePart.replace(/\s+/g, ""));
  if (typeof clock !== "string") return { error: `"${timePart}" is not a time — use HH:MM or 9am` };
  const day = dayPart ? deps.resolveDay(dayPart, today) : (deps.day ?? localKey(today));
  if (!day) return { error: `"${dayPart}" is not a day I can read` };
  let at = onDay(day, clock);
  if (!at) return { error: `"${raw}" is not a time I can read` };
  if (!dayPart && !deps.day && deps.roll && at.getTime() <= deps.now.getTime()) {
    at = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, at.getHours(), at.getMinutes());
  }
  return { at };
}
