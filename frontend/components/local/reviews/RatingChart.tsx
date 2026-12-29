"use client";

/**
 * Rating by month on a 1–5 scale. The shared AreaChart starts at zero and reads a month with no reviews as 0;
 * here a month with none is a gap in the line, not a fall to zero. One scale, two series of the same measure
 * (the month's average and the three-month average), 2 px straight lines, values on hover, a name for screen
 * readers. Its table is on the same page.
 */

import { useState } from "react";
import { PALETTE } from "@/components/charts/Viz";
import { monthName } from "./parts";

export interface RatingPoint {
  month: string;
  average: number | null;
  rolling: number | null;
}

const SERIES = [
  { key: "average", label: "That month", color: PALETTE[0] },
  { key: "rolling", label: "3-month average", color: PALETTE[1] },
] as const;

export function RatingChart({ points, height = 150, cursor = null }: { points: RatingPoint[]; height?: number; /** The month the timeline is in ("2026-11"). */ cursor?: string | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = points.length;
  if (n < 2 || !points.some((p) => p.average !== null)) return <p className="py-6 text-center text-xs text-ink3">No data</p>;
  const x = (i: number) => (100 * i) / (n - 1);
  const y = (v: number) => 100 - (100 * (v - 1)) / 4;
  const paths = (key: "average" | "rolling") => {
    let d = "";
    let open = false;
    points.forEach((p, i) => {
      const v = p[key];
      if (v === null) {
        open = false;
        return;
      }
      d += `${open ? "L" : "M"} ${x(i).toFixed(2)} ${y(v).toFixed(2)} `;
      open = true;
    });
    return d.trim();
  };
  // A point with no neighbour draws nothing as a line, so every value gets a dot too.
  const dots = (key: "average" | "rolling") => points.map((p, i) => ({ i, v: p[key] })).filter((p): p is { i: number; v: number } => p.v !== null);
  const shown = hover !== null && hover < n ? hover : null;
  const at = cursor ? points.findIndex((p) => p.month === cursor) : -1;
  const latest = [...points].reverse().find((p) => p.rolling !== null);
  const ticks = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: s.color }} /> {s.label}
          </span>
        ))}
      </div>
      <div
        className="relative"
        style={{ height }}
        role="img"
        aria-label={`Average rating by month, ${monthName(points[0].month)} to ${monthName(points[n - 1].month)}.${at >= 0 && points[at].rolling !== null ? ` ${monthName(points[at].month)}: 3-month average ${points[at].rolling!.toFixed(2)} stars.` : latest ? ` The latest 3-month average is ${latest.rolling!.toFixed(2)} stars.` : ""}`}
      >
        {[5, 3, 1].map((v) => (
          <span key={v} className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none tabular-nums text-ink3" style={{ top: `calc(8px + (100% - 30px) * ${(5 - v) / 4})` }}>
            {v}★
          </span>
        ))}
        <div
          className="absolute bottom-[22px] left-11 right-2 top-2"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width) setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - box.left) / box.width) * (n - 1)))));
          }}
          onPointerLeave={() => setHover(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            {[0, 50, 100].map((gy) => (
              <line key={gy} x1={0} x2={100} y1={gy} y2={gy} className={gy === 100 ? "stroke-line2" : "stroke-line"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {at >= 0 && <rect x={Math.max(0, x(at) - 50 / (n - 1))} y={0} width={Math.min(100, 100 / (n - 1))} height={100} fill="var(--tint)" />}
            {SERIES.map((s) => (
              <path key={s.key} d={paths(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            ))}
            {at >= 0 && <line x1={x(at)} x2={x(at)} y1={-4} y2={100} stroke="var(--acc)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
            {shown !== null && <line x1={x(shown)} x2={x(shown)} y1={0} y2={100} className="stroke-ink3" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          {SERIES.flatMap((s) =>
            dots(s.key).map((p) => (
              <span
                key={`${s.key}${p.i}`}
                className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{ left: `${x(p.i)}%`, top: `${y(p.v)}%`, backgroundColor: s.color }}
              />
            )),
          )}
          {shown !== null && (
            <div
              className="pointer-events-none absolute z-20 whitespace-nowrap rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs shadow-lg"
              style={{ top: 0, ...(x(shown) > 50 ? { right: `calc(${100 - x(shown)}% + 10px)` } : { left: `calc(${x(shown)}% + 10px)` }) }}
            >
              <div className="text-[11px] text-ink2">{monthName(points[shown].month)}</div>
              {SERIES.map((s) => (
                <div key={s.key} className="mt-0.5 flex items-center gap-1.5 text-ink">
                  <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
                  {s.label} <span className="ml-auto pl-3 font-semibold tabular-nums">{points[shown][s.key]?.toFixed(2) ?? "No reviews"}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="absolute bottom-0 left-11 right-2 h-4 text-[11px] leading-4 text-ink3" aria-hidden>
          {ticks.map((i) => (
            <span key={i} className={`absolute whitespace-nowrap ${i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: `${x(i)}%` }}>
              {monthName(points[i].month)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
