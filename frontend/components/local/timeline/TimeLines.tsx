"use client";

/**
 * Lines over time on one scale, with the timeline's cursor. Like the Tracking page's TrendLines (a line
 * starts at its first value, so something measured later never reads as 0 before it), plus:
 *
 *  - `cursor`: the moment the timeline shows. A line is drawn there, with each series' value as of then.
 *  - `domain`: the time range to draw, so every chart under one timeline lines up with the others.
 *  - a note per point for the tooltip ("#1 at 5 of 25 points").
 *
 * Colours are the chart palette in order (a series keeps its colour); beyond five, the rest aren't drawn
 * and the legend says so. Hover shows every series at the nearest moment; the table beside it has them all.
 */

import { useMemo, useState } from "react";
import { PALETTE } from "@/components/charts/Viz";
import { asOf } from "./timeline";

export interface TimePoint {
  at: string;
  value: number | null;
  /** Extra words for the tooltip. */
  note?: string;
}

export interface TimeSeries {
  key: string;
  label: string;
  points: TimePoint[];
  /** Dashed (the previous period, or "you" against others). */
  dashed?: boolean;
  /** Drawn thicker, and first in the tooltip. */
  strong?: boolean;
}

const fmtDate = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fmtWhen = (t: number, sameDay: boolean) =>
  new Date(t).toLocaleString("en-US", sameDay ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", year: "numeric" });

export function TimeLines({
  series,
  max,
  min = 0,
  format,
  label,
  cursor = null,
  domain,
  height = 160,
  empty = "Nothing measured yet.",
}: {
  series: TimeSeries[];
  max: number;
  min?: number;
  format: (v: number) => string;
  /** What the chart shows, for screen readers. */
  label: string;
  /** The moment the timeline is on (ISO). */
  cursor?: string | null;
  /** The time range drawn (ISO, oldest first). Defaults to the data's own. */
  domain?: [string, string] | null;
  height?: number;
  empty?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = series.slice(0, PALETTE.length);
  const hidden = series.length - shown.length;
  const sorted = useMemo(
    () => shown.map((s) => ({ ...s, points: s.points.filter((p) => p.value !== null && Number.isFinite(Date.parse(p.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) })),
    // `shown` is a new array each render; its content is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(shown)],
  );
  const times = [...new Set(sorted.flatMap((s) => s.points.map((p) => Date.parse(p.at))))].sort((a, b) => a - b);
  if (!times.length) return <p className="py-6 text-center text-xs text-ink2">{empty}</p>;
  const d0 = domain ? Math.min(Date.parse(domain[0]), times[0]) : times[0];
  const d1 = domain ? Math.max(Date.parse(domain[1]), times[times.length - 1]) : times[times.length - 1];
  const span = d1 - d0;
  // A single moment sits in the middle.
  const x = (t: number) => (span <= 0 ? 50 : ((t - d0) / span) * 100);
  const y = (v: number) => 100 - ((Math.min(max, Math.max(min, v)) - min) / (max - min || 1)) * 100;
  const valueAt = (s: (typeof sorted)[number], t: number) => asOf(s.points, t);
  const sameDay = new Set(times.map((t) => new Date(t).toDateString())).size < times.length;
  const hoverT = hover === null ? null : times[hover];
  const cursorT = cursor && Number.isFinite(Date.parse(cursor)) ? Math.max(d0, Math.min(d1, Date.parse(cursor))) : null;
  const tipT = hoverT ?? null;
  const order = [...sorted.keys()].sort((a, b) => Number(!!sorted[b].strong) - Number(!!sorted[a].strong));
  const summary = sorted
    .map((s) => {
      const p = valueAt(s, cursorT ?? d1);
      return `${s.label}: ${p?.value == null ? "not measured yet" : format(p.value)}`;
    })
    .join(". ");

  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
        {sorted.map((s, i) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <svg width={14} height={4} aria-hidden>
              <line x1={0} y1={2} x2={14} y2={2} stroke={PALETTE[i]} strokeWidth={s.strong ? 3 : 2} strokeDasharray={s.dashed ? "3 2" : undefined} />
            </svg>
            {s.label}
          </span>
        ))}
        {hidden > 0 && <span className="text-ink3">and {hidden} more in the table</span>}
      </div>
      <div className="relative" style={{ height }} role="img" aria-label={`${label}${cursorT !== null ? `, as of ${fmtWhen(cursorT, sameDay)}` : ""}. ${summary}.`}>
        {[max, (max + min) / 2, min].map((v) => (
          <span key={v} className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none text-ink3 tabular-nums" style={{ top: `calc(8px + (100% - 30px) * ${1 - (v - min) / (max - min || 1)})` }}>
            {format(v)}
          </span>
        ))}
        <div
          className="absolute top-2 right-2 bottom-[22px] left-11"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            if (!box.width) return;
            const t = d0 + ((e.clientX - box.left) / box.width) * span;
            let best = 0;
            times.forEach((tt, i) => {
              if (Math.abs(tt - t) < Math.abs(times[best] - t)) best = i;
            });
            setHover(best);
          }}
          onPointerLeave={() => setHover(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            {[0, 50, 100].map((gy) => (
              <line key={gy} x1={0} x2={100} y1={gy} y2={gy} className={gy === 100 ? "stroke-line2" : "stroke-line"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {sorted.map((s, i) => {
              const d = s.points.map((p, j) => `${j ? "L" : "M"} ${x(Date.parse(p.at)).toFixed(2)} ${y(p.value!).toFixed(2)}`).join(" ");
              return s.points.length > 1 ? (
                <path key={s.key} d={d} fill="none" stroke={PALETTE[i]} strokeWidth={s.strong ? 3 : 2} strokeDasharray={s.dashed ? "4 3" : undefined} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ) : null;
            })}
            {cursorT !== null && <line x1={x(cursorT)} x2={x(cursorT)} y1={-4} y2={100} stroke="var(--acc)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
            {hoverT !== null && <line x1={x(hoverT)} x2={x(hoverT)} y1={0} y2={100} className="stroke-ink3" strokeWidth={1} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />}
          </svg>
          {sorted.map((s, i) =>
            s.points.map((p) => (
              <span key={`${s.key}-${p.at}`} className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${x(Date.parse(p.at))}%`, top: `${y(p.value!)}%`, background: PALETTE[i] }} />
            )),
          )}
          {/* Where each line is at the cursor: a ring on its latest value then. */}
          {cursorT !== null &&
            sorted.map((s, i) => {
              const p = valueAt(s, cursorT);
              if (!p || p.value === null) return null;
              return (
                <span
                  key={`cur-${s.key}`}
                  className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel transition-[left,top] duration-300 motion-reduce:transition-none"
                  style={{ left: `${x(cursorT)}%`, top: `${y(p.value)}%`, background: PALETTE[i] }}
                />
              );
            })}
          {tipT !== null && (
            <div
              className="pointer-events-none absolute z-20 rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
              style={{ top: 0, ...(x(tipT) > 50 ? { right: `calc(${100 - x(tipT)}% + 10px)` } : { left: `calc(${x(tipT)}% + 10px)` }) }}
            >
              <div className="text-[11px] text-ink2">{fmtWhen(tipT, sameDay)}</div>
              {order.map((i) => {
                const s = sorted[i];
                const p = valueAt(s, tipT);
                return (
                  <div key={s.key} className="mt-0.5 flex items-center gap-1.5 text-ink">
                    <span className="size-2 rounded-full" style={{ background: PALETTE[i] }} />
                    {s.label}
                    <span className="ml-auto pl-3 font-semibold tabular-nums">{p?.value == null ? "—" : format(p.value)}</span>
                    {p?.note && <span className="text-[11px] text-ink2">{p.note}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="absolute right-2 bottom-0 left-11 h-4 text-[11px] leading-4 text-ink3" aria-hidden>
          <span className="absolute left-0">{fmtDate(d0)}</span>
          {span > 0 && <span className="absolute right-0">{fmtDate(d1)}</span>}
        </div>
      </div>
    </div>
  );
}
