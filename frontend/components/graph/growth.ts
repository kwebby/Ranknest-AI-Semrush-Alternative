/**
 * The graph's growth timeline: which nodes were there on a given day, and in what order a replay
 * brings them in. It needs a date (`at`) on every node and at least two days between them; without
 * that there is no timeline.
 *
 * Two ways through the same history:
 *   - the timeline's handle moves by whole days, so it shows what was there at the end of that day;
 *   - a replay moves by progress, 0 to 1. Half of it follows the calendar and half follows the
 *     count, so quiet months go by quickly and a busy day (a backfill, say) still arrives one node
 *     after another instead of all at once.
 *
 * Pure: no React and no canvas, so it's tested on its own.
 */

const DAY = 86_400_000;
/** The most bars the timeline draws. */
export const MAX_BARS = 60;

export interface GraphSpan {
  /** The start of the first day (local time), in epoch ms. */
  from: number;
  /** How many days there are, the first and last included. */
  days: number;
  /** How many nodes were added in each part of the timeline, oldest first. */
  bars: readonly number[];
}

export interface Growth {
  span: GraphSpan;
  /** Node ids, oldest first. Nodes with the same date keep the order they came in. */
  ids: readonly string[];
  /** When each one was added, in days from `span.from`. */
  days: readonly number[];
  /** When each one arrives in a replay: 0 up to, but not including, 1. */
  arrive: readonly number[];
}

export function buildGrowth(nodes: readonly { id: string; at?: number }[]): Growth | null {
  if (nodes.length < 2 || nodes.some((n) => !Number.isFinite(n.at))) return null;
  const sorted = nodes.map((n, i) => ({ id: n.id, at: n.at as number, i })).sort((a, b) => a.at - b.at || a.i - b.i);
  const from = new Date(sorted[0].at).setHours(0, 0, 0, 0);
  const days = Math.floor((sorted[sorted.length - 1].at - from) / DAY) + 1;
  if (days < 2) return null;
  const bars = new Array<number>(Math.min(MAX_BARS, days)).fill(0);
  const at = sorted.map((n) => (n.at - from) / DAY);
  for (const d of at) bars[Math.min(bars.length - 1, Math.floor((d / days) * bars.length))] += 1;
  return {
    span: { from, days, bars },
    ids: sorted.map((n) => n.id),
    days: at,
    arrive: at.map((d, i) => 0.5 * (d / days) + 0.5 * (i / sorted.length)),
  };
}

/** How many of the sorted values are below `limit`. */
function countBelow(sorted: readonly number[], limit: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How many nodes had been added by the end of day `day` (1 is the first day). */
export const countAtDay = (g: Growth, day: number): number => countBelow(g.days, day);

/** How many nodes a replay has brought in by `progress`. */
export const countAtProgress = (g: Growth, progress: number): number => countBelow(g.arrive, progress);

/** Where a replay's playhead stands on the calendar, in days from the start. It never goes back. */
export function dayAtProgress(g: Growth, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  const i = countAtProgress(g, p);
  const p0 = i > 0 ? g.arrive[i - 1] : 0;
  const d0 = i > 0 ? g.days[i - 1] : 0;
  const p1 = i < g.arrive.length ? g.arrive[i] : 1;
  const d1 = i < g.days.length ? g.days[i] : g.span.days;
  return p1 > p0 ? d0 + ((p - p0) / (p1 - p0)) * (d1 - d0) : d1;
}

/** The date of a point on the timeline, for its label. `null` is now: the last day. */
export function dayDate(span: GraphSpan, day: number | null): Date {
  const n = Math.min(span.days, Math.max(1, Math.ceil(day ?? span.days)));
  // Noon, so an hour gained or lost to daylight saving can't change the day.
  return new Date(span.from + (n - 1) * DAY + DAY / 2);
}
