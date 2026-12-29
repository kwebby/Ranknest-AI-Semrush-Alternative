import { usd } from "@/lib/dataforseo/prices";
import type { HistoryRow } from "@/lib/geo/fanout/history";

/** The History page's timeline. Pure, so it's tested (__tests__/history-days.test.ts). */

export interface HistoryDay {
  /** "2026-12-01", in the user's own time zone. */
  day: string;
  label: string;
  /** Newest first. */
  rows: HistoryRow[];
  cost: string;
}

const total = (rows: readonly HistoryRow[]): number => Math.round(rows.reduce((n, r) => n + (r.cost ?? 0), 0) * 1e6) / 1e6;

/** What lookups cost together, as DataForSEO reported it. Checks have no cost of their own. */
export const costText = (rows: readonly HistoryRow[]): string => (total(rows) > 0 ? usd(total(rows)) : "$0");

const two = (n: number) => String(n).padStart(2, "0");

/** The rows by the day they were made, newest first, whatever order the table has them in. */
export function byDay(rows: readonly HistoryRow[], now = new Date()): HistoryDay[] {
  const days = new Map<string, HistoryRow[]>();
  for (const r of [...rows].sort((a, b) => b.at.localeCompare(a.at))) {
    const at = new Date(r.at);
    const day = Number.isNaN(at.getTime()) ? "" : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
    const list = days.get(day);
    if (list) list.push(r);
    else days.set(day, [r]);
  }
  return [...days].map(([day, list]) => {
    const at = new Date(list[0].at);
    return {
      day,
      label: day ? at.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }) : "No date",
      rows: list,
      cost: list.every((r) => r.kind === "check") ? "From checks" : costText(list),
    };
  });
}
