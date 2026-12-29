"use client";

/**
 * One measure a month, as bars (counts) or a line (an average, with gaps for months with nothing to
 * average), with the timeline's cursor on the month it's in. One colour for one measure; months the data
 * doesn't fully cover are drawn lighter and say so on hover.
 */

import { useState } from "react";

export interface MonthValue {
  /** "2026-11". */
  month: string;
  value: number | null;
  /** The data covers this month only in part: its bar is lighter, and the tooltip says so. */
  partial?: boolean;
  note?: string;
}

const monthName = (key: string, year = false) => new Date(`${key}-15T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: year ? "numeric" : undefined, timeZone: "UTC" });

/** The next round number up, for the top of a scale. */
export function niceTop(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return ([1, 2, 2.5, 5, 10].find((m) => m * power >= value) ?? 10) * power;
}

export function MonthChart({
  rows,
  kind,
  format,
  label,
  min = 0,
  max,
  cursor = null,
  height = 140,
  color = "var(--s1)",
  unit,
}: {
  rows: MonthValue[];
  kind: "bars" | "line";
  format: (v: number) => string;
  label: string;
  min?: number;
  /** The scale's top; the data's rounded up when left out. */
  max?: number;
  /** The month the timeline is in ("2026-11"). */
  cursor?: string | null;
  height?: number;
  color?: string;
  /** "reviews", for the tooltip. */
  unit?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = rows.length;
  if (!n) return <p className="py-6 text-center text-xs text-ink2">Nothing to show yet.</p>;
  const top = max ?? niceTop(Math.max(1, ...rows.map((r) => r.value ?? 0)));
  const y = (v: number) => 100 - ((Math.min(top, Math.max(min, v)) - min) / (top - min || 1)) * 100;
  const cx = (i: number) => ((i + 0.5) / n) * 100;
  const bw = (100 / n) * 0.66;
  const at = cursor ? rows.findIndex((r) => r.month === cursor) : -1;
  const ticks = [...new Set([0, Math.floor((n - 1) / 2), n - 1])];
  const line = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.value !== null)
    .reduce<string[][]>((runs, { r, i }, j, all) => {
      // A month with no value breaks the line.
      if (!j || all[j - 1].i !== i - 1) runs.push([]);
      runs[runs.length - 1].push(`${runs[runs.length - 1].length ? "L" : "M"} ${cx(i).toFixed(2)} ${y(r.value!).toFixed(2)}`);
      return runs;
    }, []);
  const h = hover === null ? null : rows[hover];
  const now = at >= 0 ? rows[at] : null;
  return (
    <div
      className="relative"
      style={{ height }}
      role="img"
      aria-label={`${label}, ${monthName(rows[0].month, true)} to ${monthName(rows[n - 1].month, true)}.${now ? ` ${monthName(now.month, true)}: ${now.value === null ? "none" : format(now.value)}.` : ""}`}
    >
      {[top, (top + min) / 2, min].map((v) => (
        <span key={v} className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none text-ink3 tabular-nums" style={{ top: `calc(8px + (100% - 30px) * ${1 - (v - min) / (top - min || 1)})` }}>
          {format(v)}
        </span>
      ))}
      <div
        className="absolute top-2 right-2 bottom-[22px] left-11"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (box.width) setHover(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          {[0, 50, 100].map((gy) => (
            <line key={gy} x1={0} x2={100} y1={gy} y2={gy} className={gy === 100 ? "stroke-line2" : "stroke-line"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {at >= 0 && <rect x={cx(at) - 50 / n} y={0} width={100 / n} height={100} fill="var(--tint)" />}
          {kind === "bars"
            ? rows.map((r, i) =>
                r.value ? <rect key={r.month} x={cx(i) - bw / 2} y={y(r.value)} width={bw} height={100 - y(r.value)} fill={color} fillOpacity={r.partial ? 0.45 : hover === null || hover === i ? 1 : 0.6} /> : null,
              )
            : line.map((d, k) => <path key={k} d={d.join(" ")} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
          {at >= 0 && <line x1={cx(at)} x2={cx(at)} y1={-4} y2={100} stroke="var(--acc)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        </svg>
        {kind === "line" &&
          rows.map((r, i) =>
            r.value === null ? null : (
              <span key={r.month} className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${cx(i)}%`, top: `${y(r.value)}%`, background: color, opacity: r.partial ? 0.5 : 1 }} />
            ),
          )}
        {h && hover !== null && (
          <div
            className="pointer-events-none absolute z-20 rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
            style={{ top: 0, ...(cx(hover) > 50 ? { right: `calc(${100 - cx(hover)}% + 10px)` } : { left: `calc(${cx(hover)}% + 10px)` }) }}
          >
            <div className="text-[11px] text-ink2">{monthName(h.month, true)}</div>
            <div className="mt-0.5 font-semibold text-ink tabular-nums">
              {h.value === null ? "None" : format(h.value)}
              {unit && h.value !== null ? <span className="font-normal text-ink2"> {unit}</span> : null}
            </div>
            {h.note && <div className="text-[11px] text-ink2">{h.note}</div>}
            {h.partial && <div className="text-[11px] text-ink2">Not every review of this month was pulled</div>}
          </div>
        )}
      </div>
      <div className="absolute right-2 bottom-0 left-11 h-4 text-[11px] leading-4 text-ink3" aria-hidden>
        {ticks.map((i) => (
          <span key={i} className={`absolute whitespace-nowrap ${i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: i === 0 ? 0 : i === n - 1 ? "100%" : `${cx(i)}%` }}>
            {monthName(rows[i].month, i === 0 || i === n - 1)}
          </span>
        ))}
      </div>
    </div>
  );
}
