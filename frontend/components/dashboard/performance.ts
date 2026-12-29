/**
 * Search performance, the parts that aren't about pixels: which ranking band a query is in, how the
 * days fill the calendar, and where a query goes on the opportunities map. Pure, so it is tested
 * on its own (components/dashboard/__tests__/performance.test.ts).
 */

import type { DailyPoint, TopQuery } from "@/lib/gsc/types";

export type PerformanceLayout = "overview" | "opportunities" | "calendar";
export const PERFORMANCE_LAYOUTS: readonly PerformanceLayout[] = ["overview", "opportunities", "calendar"];

/** The query or day in the details panel. */
export type Picked = { kind: "query" | "day"; key: string };

/**
 * The band a position is in, as an index into metrics.positionBuckets. The limits are the ones
 * lib/gsc/reports.ts counts with, so the table's filter and the chart always agree.
 */
export const bandOf = (position: number): number => (position <= 3 ? 0 : position <= 10 ? 1 : position <= 20 ? 2 : 3);

/** "28 Nov" or "Sat, 28 Nov 2026" from a Search Console day (YYYY-MM-DD). No time zone can move it. */
export function dayName(ymd: string, long = false): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...(long ? { weekday: "short", year: "numeric" } : {}) });
}

export const dayCtr = (d: Pick<DailyPoint, "clicks" | "impressions">): number | null => (d.impressions > 0 ? d.clicks / d.impressions : null);

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Each day's column (0 is Sunday) and its shade, 0 to 4, between the quietest and busiest day. */
export function calendarDays(daily: readonly DailyPoint[]): { day: DailyPoint; column: number; level: number }[] {
  const clicks = daily.map((d) => d.clicks);
  const lo = Math.min(...clicks);
  const span = Math.max(...clicks) - lo;
  return daily.map((day) => ({
    day,
    column: new Date(`${day.date}T00:00:00Z`).getUTCDay() || 0,
    level: span > 0 ? Math.min(4, Math.floor(((day.clicks - lo) / span) * 5)) : 2,
  }));
}

/** The next round number at or above a value: 1, 2, 2.5 or 5 times a power of ten. */
export function roundUp(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 2.5, 5, 10].find((m) => m * power >= value) ?? 10) * power;
}

export interface Bubble {
  query: TopQuery;
  /** Percent from the left and from the top. */
  x: number;
  y: number;
  /** Diameter in px. Its area follows the clicks. */
  size: number;
}

/**
 * The opportunities map: position across (1 on the left), impressions up, clicks as size. High and
 * to the right is a query many people see and few reach.
 */
export function opportunityMap(queries: readonly TopQuery[]): { bubbles: Bubble[]; lastPosition: number; top: number } {
  const lastPosition = Math.max(12, Math.ceil(Math.max(0, ...queries.map((q) => q.position))));
  const top = roundUp(Math.max(0, ...queries.map((q) => q.impressions)));
  const most = Math.max(1, ...queries.map((q) => q.clicks));
  return {
    lastPosition,
    top,
    bubbles: queries.map((query) => ({
      query,
      x: ((Math.max(1, query.position) - 1) / (lastPosition - 1)) * 100,
      y: (1 - query.impressions / top) * 100,
      size: Math.round(12 + Math.sqrt(Math.max(0, query.clicks) / most) * 28),
    })),
  };
}

export type LabelSide = "right" | "left" | "above" | "below";

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Where each bubble's name goes, so no name covers a bubble or another name, or leaves the map. The
 * most seen queries choose first. A name that fits nowhere is left out (null): it still shows when
 * its bubble is pointed at or focused, and in the table. `inset` is the map's margin, in px.
 */
export function placeLabels(bubbles: readonly Bubble[], width: number, height: number, inset: number): (LabelSide | null)[] {
  const centre = bubbles.map((b) => ({ x: inset + (b.x / 100) * (width - inset * 2), y: inset + (b.y / 100) * (height - inset * 2), r: b.size / 2 }));
  const circles: Box[] = centre.map(({ x, y, r }) => ({ left: x - r, right: x + r, top: y - r, bottom: y + r }));
  const taken: Box[] = [];
  const out: (LabelSide | null)[] = bubbles.map(() => null);
  const order = bubbles.map((_, i) => i).sort((a, b) => bubbles[b].query.impressions - bubbles[a].query.impressions);
  for (const i of order) {
    const { x, y, r } = centre[i];
    // 11 px Inter is about 6 px a letter. A little more, so a name never touches its neighbour.
    const w = bubbles[i].query.query.length * 6.2 + 4;
    const h = 16;
    const gap = 5;
    const sides: [LabelSide, Box][] = [
      ["right", { left: x + r + gap, right: x + r + gap + w, top: y - h / 2, bottom: y + h / 2 }],
      ["left", { left: x - r - gap - w, right: x - r - gap, top: y - h / 2, bottom: y + h / 2 }],
      ["above", { left: x - w / 2, right: x + w / 2, top: y - r - gap - h, bottom: y - r - gap }],
      ["below", { left: x - w / 2, right: x + w / 2, top: y + r + gap, bottom: y + r + gap + h }],
    ];
    for (const [side, box] of sides) {
      const inside = box.left >= 2 && box.right <= width - 2 && box.top >= 2 && box.bottom <= height - 2;
      if (!inside || taken.some((t) => overlap(t, box)) || circles.some((c, j) => j !== i && overlap(c, box))) continue;
      taken.push(box);
      out[i] = side;
      break;
    }
  }
  return out;
}
