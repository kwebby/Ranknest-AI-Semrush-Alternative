/**
 * The Local timeline's arithmetic: which moments to step through, what was true at each one, and how a
 * number changed since the step before. Pure and client-safe (no React, no DOM, no clock): the hook in
 * ./useTimeline.ts and the pages call these, and the tests check them on their own.
 *
 * A step is one moment the user did something: a scan, a review pull, an AI check. Work done close
 * together ("Update all" scanning four keywords within a minute) is one step, so Play shows one change
 * for one click, not four.
 */

export interface Dated {
  /** ISO time. */
  at: string;
}

export interface TimelineStep<T extends Dated = Dated> {
  /** The step's time: its last item's (what's shown is the state once all of it was done). */
  at: string;
  /** Its first item's time. */
  from: string;
  /** Oldest first. */
  items: T[];
}

/** A new step starts after this long with nothing done. */
export const STEP_GAP_MS = 30 * 60_000;
/** And when a step would otherwise cover more than this. */
export const STEP_SPAN_MS = 6 * 3_600_000;
/** Play moves one step a second. */
export const STEP_MS = 1000;
/** How long numbers and colours take to ease into the next step's. Shorter than a step, so each lands. */
export const TWEEN_MS = 700;

const time = (at: string | number): number => (typeof at === "number" ? at : Date.parse(at));
const valid = (at: string): boolean => Number.isFinite(Date.parse(at));

/**
 * The steps to go through, oldest first. Items with no valid time are left out. `gapMs: 0` makes every
 * distinct time its own step (items at the very same time still share one).
 */
export function stepsOf<T extends Dated>(items: readonly T[], opts: { gapMs?: number; spanMs?: number } = {}): TimelineStep<T>[] {
  const gap = opts.gapMs ?? STEP_GAP_MS, span = opts.spanMs ?? STEP_SPAN_MS;
  const sorted = items.filter((i) => valid(i.at)).sort((a, b) => time(a.at) - time(b.at));
  const steps: TimelineStep<T>[] = [];
  for (const item of sorted) {
    const last = steps[steps.length - 1];
    const t = time(item.at);
    if (last && t - time(last.at) <= gap && t - time(last.from) <= span) {
      last.items.push(item);
      last.at = item.at;
    } else steps.push({ at: item.at, from: item.at, items: [item] });
  }
  return steps;
}

/** The newest item at or before `when`, or null when there's none yet. `atOf` reads an item's time. */
export function asOf<T>(items: readonly T[], when: string | number, atOf: (item: T) => string = (i) => (i as unknown as Dated).at): T | null {
  const w = time(when);
  let best: T | null = null, bestT = -Infinity;
  for (const item of items) {
    const t = time(atOf(item));
    if (Number.isFinite(t) && t <= w && t >= bestT) {
      best = item;
      bestT = t;
    }
  }
  return best;
}

/** Every item at or before `when`, in the order given. */
export function upTo<T>(items: readonly T[], when: string | number, atOf: (item: T) => string = (i) => (i as unknown as Dated).at): T[] {
  const w = time(when);
  return items.filter((i) => time(atOf(i)) <= w);
}

/** The index of the last time at or before `when` in times sorted oldest first, or -1. */
export function indexAsOf(times: readonly string[], when: string | number): number {
  const w = time(when);
  let found = -1;
  times.forEach((t, i) => {
    if (time(t) <= w) found = i;
  });
  return found;
}

export interface Change {
  dir: "up" | "down" | "same";
  /** now − before. */
  delta: number;
  /** Whether the change is good news: null when nothing changed. */
  better: boolean | null;
}

/**
 * How a number moved since the step before: null when either side is unknown (nothing to compare).
 * `lowerIsBetter` for ranks. Changes smaller than `epsilon` count as the same.
 */
export function changeOf(now: number | null | undefined, before: number | null | undefined, opts: { lowerIsBetter?: boolean; epsilon?: number } = {}): Change | null {
  if (now === null || now === undefined || before === null || before === undefined || !Number.isFinite(now) || !Number.isFinite(before)) return null;
  const delta = now - before;
  if (Math.abs(delta) < (opts.epsilon ?? 1e-9)) return { dir: "same", delta: 0, better: null };
  const dir = delta > 0 ? "up" : "down";
  return { dir, delta, better: opts.lowerIsBetter ? delta < 0 : delta > 0 };
}

/* ───────────────────────────── stepping ───────────────────────────── */

const clamp = (i: number, count: number): number => (count <= 0 ? 0 : Math.max(0, Math.min(count - 1, Math.round(i))));

/** One step back or forward (or more), kept inside the timeline. */
export const stepBy = (index: number, by: number, count: number): number => clamp(index + by, count);

/** Where Play starts: from the start when it's at the end (Play again replays it), else from here. */
export const playFrom = (index: number, count: number): number => (count > 1 && index >= count - 1 ? 0 : clamp(index, count));

/** One tick of Play: the next step, and whether it keeps playing (it stops on the last step). */
export function tick(index: number, count: number): { index: number; playing: boolean } {
  const next = clamp(index + 1, count);
  return { index: next, playing: next < count - 1 };
}

/** Every step Play shows from `index`, in order (the one it starts on first). */
export function playOrder(index: number, count: number): number[] {
  const out: number[] = [];
  let i = playFrom(index, count), playing = count > 1;
  out.push(i);
  while (playing) {
    const t = tick(i, count);
    i = t.index;
    playing = t.playing;
    out.push(i);
  }
  return out;
}

/** The index to keep when the number of steps changes: the last step stays the last (new work is shown). */
export function keepIndex(index: number, before: number, after: number): number {
  if (after <= 0) return 0;
  if (before <= 0 || index >= before - 1) return after - 1;
  return clamp(index, after);
}

/* ───────────────────────────── motion ───────────────────────────── */

/** Between two numbers, `t` from 0 to 1. A missing side jumps at the halfway point. */
export function mix(from: number | null, to: number | null, t: number): number | null {
  if (to === null) return t < 0.5 ? from : null;
  if (from === null) return t < 0.5 ? null : to;
  return from + (to - from) * t;
}

/** The ease every timeline animation uses: fast, then settling. */
export const easeOut = (t: number): number => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

/* ───────────────────────────── words ───────────────────────────── */

/** "Dec 5, 1:55 PM": a step's time on its label. */
export function stepTime(at: string, withTime = true): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleString("en-US", withTime ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", year: "numeric" });
}

/** "Dec 5" alone, or "Dec 5, 1:55 PM" when two steps fall on the same day (the time tells them apart). */
export function stepLabels(steps: readonly Pick<TimelineStep, "at">[]): string[] {
  const day = (at: string) => new Date(at).toDateString();
  return steps.map((s, i) => {
    const sameDay = steps.some((o, j) => j !== i && day(o.at) === day(s.at));
    return sameDay ? stepTime(s.at) : new Date(s.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: new Date(s.at).getFullYear() === new Date(steps[steps.length - 1].at).getFullYear() ? undefined : "numeric" });
  });
}

/** "2 scans, 1 review pull": what happened at a step, counted by kind, in the order of `words`. */
export function countWords(kinds: readonly string[], words: Record<string, [one: string, many: string]>): string {
  const counts = new Map<string, number>();
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  return Object.keys(words)
    .filter((k) => counts.has(k))
    .map((k) => {
      const n = counts.get(k)!;
      return `${n} ${n === 1 ? words[k][0] : words[k][1]}`;
    })
    .join(", ");
}
