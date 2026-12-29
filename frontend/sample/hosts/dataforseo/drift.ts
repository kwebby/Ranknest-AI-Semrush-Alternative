/**
 * How results change over time. They're always the same for the same day, and move a little from one day to the
 * next, so repeat runs show a real trend. There are two kinds:
 *
 * - Numbers world.ts fixes (example.com's backlinks) are exact today, and smaller the further back you look.
 * - Everything else follows the calendar, so it also changes when someone runs it again tomorrow.
 *
 * Both use the day the request is about, so asking about an earlier day (../../asof.ts) gives that day's results.
 * example.com's own rankings need neither: they come from Search Console, which already has a value for every day.
 */
import { sampleNow, seeded } from "../../world";

const DAY = 86_400_000;

/** The day this request is about, as a number that goes up by one each day. */
export const today = (): number => Math.floor(sampleNow().getTime() / DAY);
/** How many days ago that was. 0 is today. */
export const ago = (): number => Math.max(0, Math.round((Date.now() - sampleNow().getTime()) / DAY));
/** The month this request is about, as a number that goes up by one each month. */
export const thisMonth = (): number => { const d = sampleNow(); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

/** A smooth line from -1 to 1. It takes `every` steps to get from one made-up point to the next. */
export function wave(key: string, at: number, every: number): number {
  const x = at / every, i = Math.floor(x), f = x - i, ease = f * f * (3 - 2 * f), a = seeded(`${key}|${i}`), b = seeded(`${key}|${i + 1}`);
  return (a + (b - a) * ease) * 2 - 1;
}

/** A number from 0 to 1, like seeded(), that slowly changes from day to day. `by` is how much of it can change. */
export const drifting = (key: string, by = 0.2, every = 7, at = today()): number => seeded(key) * (1 - by) + ((wave(`drift|${key}`, at, every) + 1) / 2) * by;

/** 1 today, and smaller on earlier days: a number that has grown by `monthly` each month, with small ups and downs. */
export function grownSince(key: string, monthly: number, wobble = 0.012, n = ago()): number {
  return n ? Math.max(0.1, (1 - (monthly * n) / 30) * (1 + wobble * wave(`grown|${key}`, Math.floor(Date.now() / DAY) - n, 5))) : 1;
}
