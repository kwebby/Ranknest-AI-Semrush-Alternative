"use client";

import { PeriodChart } from "@/components/dashboard/PeriodChart";
import { SiteText } from "@/components/v2/SiteIcon";
import type { TrendGraphPoint } from "@/lib/trends/types";

/** A point's name. Hourly points all have the same date, so they need the time. */
function pointName(point: TrendGraphPoint, hourly: boolean): string {
  if (hourly && point.time) return new Date(point.time * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day = /^\d{4}-\d{2}-\d{2}$/.test(point.date) ? new Date(`${point.date}T00:00:00Z`) : null;
  return day && !Number.isNaN(day.getTime()) ? day.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : point.date;
}

/**
 * Google Trends' interest over time for the keyword that was explored, with its numbers beside it.
 * They're relative, from 0 to 100, where 100 is the keyword's own busiest point.
 */
export function InterestChart({ points, keyword, range }: { points: TrendGraphPoint[]; keyword: string; range?: string }) {
  const hourly = range === "today";
  const usable = points.filter((p) => Number.isFinite(p.value));
  if (usable.length < 2) return null;
  const names = usable.map((p) => pointName(p, hourly));
  return (
    <section aria-labelledby="interest" className="rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="interest" className="font-semibold text-ink">
          Interest over time — “<SiteText untrusted>{keyword}</SiteText>”
        </h2>
        <span className="text-[11px] text-ink2">{hourly ? "Past 24 hours" : "Past 30 days"}. Relative: 100 is the peak.</span>
      </div>
      <div className="grid gap-4 min-[900px]:grid-cols-[minmax(0,1fr)_200px]">
        <PeriodChart points={usable.map((p) => p.value)} names={names} unit="interest" label={`Interest in ${keyword}, ${names[0]} to ${names[names.length - 1]}`} />
        <div className="h-[144px] overflow-y-auto rounded-md border border-line" tabIndex={0} role="group" aria-label="Interest over time, as a table">
          <table className="rn-tbl">
            <thead>
              <tr>
                <th scope="col">{hourly ? "Time" : "Day"}</th>
                <th scope="col" className="text-right">
                  Interest
                </th>
              </tr>
            </thead>
            <tbody>
              {usable.map((p, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap">{names[i]}</td>
                  <td className="text-right tabular-nums">{p.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
