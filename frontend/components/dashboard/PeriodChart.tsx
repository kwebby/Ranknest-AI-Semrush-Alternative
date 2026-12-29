"use client";

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { hasBothPeriods, PERIOD_DAYS, periodLabels, pointDay } from "./home";

/**
 * An insight's daily line. When it covers both 28-day periods, the earlier one is dashed and grey and
 * the current one is solid green, so the two compare without a second chart. Any other length is
 * drawn as one line. The viewBox stretches to its box, and strokes keep their width.
 *
 * PeriodSpark is the small one on a card. PeriodChart adds an axis, the dates and the value of the
 * day being pointed at. Both are on one scale.
 */

const W = 100;
const H = 34;
/** Keeps a sparkline's stroke inside its box. The chart has none, so 0 sits exactly on its 0 line. */
const SPARK_PAD = 2;

interface Scale {
  lo: number;
  hi: number;
  pad: number;
}

function paths(points: readonly number[], scale: Scale, invert: boolean, split: boolean): { previous: string | null; current: string } {
  const span = scale.hi - scale.lo;
  const x = (i: number) => (points.length > 1 ? (i / (points.length - 1)) * W : W / 2);
  const y = (v: number) => {
    if (span === 0) return H / 2;
    const t = (v - scale.lo) / span;
    const { pad } = scale;
    return invert ? pad + t * (H - 2 * pad) : H - pad - t * (H - 2 * pad);
  };
  const draw = (from: number, to: number) => {
    const out: string[] = [];
    for (let i = from; i < to; i += 1) out.push(`${i === from ? "M" : "L"} ${x(i).toFixed(2)} ${y(points[i]).toFixed(2)}`);
    return out.join(" ");
  };
  if (!split || !hasBothPeriods(points)) return { previous: null, current: draw(0, points.length) };
  // The current line starts from the last earlier day, so the two join.
  return { previous: draw(0, PERIOD_DAYS), current: draw(PERIOD_DAYS - 1, points.length) };
}

function Lines({ points, scale, invert, split = true }: { points: readonly number[]; scale: Scale; invert: boolean; split?: boolean }) {
  const { previous, current } = paths(points, scale, invert, split);
  const common = { strokeLinejoin: "round", vectorEffect: "non-scaling-stroke" } as const;
  return (
    <>
      {previous && <path d={previous} fill="none" stroke="var(--ref)" strokeWidth={1.5} strokeDasharray="4 3" {...common} />}
      <path d={current} fill="none" stroke="var(--acc)" strokeWidth={2} {...common} />
    </>
  );
}

const finite = (points: readonly number[]) => points.filter((v) => Number.isFinite(v));

export function PeriodSpark({ points, invert = false, label, className = "h-8 w-full" }: { points: readonly number[]; invert?: boolean; label: string; className?: string }) {
  const values = finite(points);
  if (values.length < 2) return null;
  const scale = { lo: Math.min(...values), hi: Math.max(...values), pad: SPARK_PAD };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} overflow="visible" className={className}>
      <Lines points={values} scale={scale} invert={invert} />
    </svg>
  );
}

/** What each line means. Null when the dates aren't known. */
export function PeriodKey({ through, className = "" }: { through: string | null | undefined; className?: string }) {
  const periods = periodLabels(through);
  if (!periods) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] leading-4 text-ink2 ${className}`}>
      <span className="inline-flex items-center gap-1.5">
        <svg aria-hidden width={14} height={4} className="shrink-0">
          <path d="M0 2H14" stroke="var(--ref)" strokeWidth={2} strokeDasharray="4 3" />
        </svg>
        {periods.previous}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg aria-hidden width={14} height={4} className="shrink-0">
          <path d="M0 2H14" stroke="var(--acc)" strokeWidth={3} />
        </svg>
        {periods.current}
      </span>
    </div>
  );
}

export function PeriodChart({
  points,
  invert = false,
  label,
  unit,
  through = null,
  names,
}: {
  points: readonly number[];
  invert?: boolean;
  label: string;
  /** What one value counts, as in "29 clicks". */
  unit: string;
  /** The last point's day (YYYY-MM-DD). */
  through?: string | null;
  /** Each point's own name, such as a time. Then it's one line, not two periods. */
  names?: readonly string[];
}) {
  const [at, setAt] = useState<number | null>(null);
  const tip = useId();
  const values = finite(points);
  if (values.length < 2) return null;

  const last = values.length - 1;
  const show = (v: number) => (invert ? v.toFixed(1) : Math.round(v).toLocaleString("en-US"));
  const hi = Math.max(...values);
  // Counts start at 0. Positions don't: 1 is the best there is, and it's at the top.
  const scale: Scale = invert ? { lo: Math.min(1, ...values), hi: Math.max(2, hi), pad: 0 } : { lo: 0, hi: Math.max(1, hi), pad: 0 };
  const split = !names && hasBothPeriods(values);
  const day = (i: number) => names?.[i] ?? pointDay(through, i, values.length) ?? `Day ${i + 1}`;
  const point = at === null ? null : Math.min(at, last);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width) setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width) * last))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const now = point ?? last;
    const to = { ArrowLeft: now - 1, ArrowRight: point === null ? last : now + 1, Home: 0, End: last }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setAt(Math.max(0, Math.min(last, to)));
    } else if (e.key === "Escape") setAt(null);
  };

  return (
    <div className="grid grid-cols-[34px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-[11px] leading-4 text-ink3">
      <div aria-hidden className="-my-2 flex flex-col justify-between text-right">
        <span>{show(invert ? scale.lo : scale.hi)}</span>
        <span>{show(invert ? scale.hi : scale.lo)}</span>
      </div>
      <div
        role="group"
        aria-label={`${label}. Use the left and right arrow keys to read each value.`}
        aria-describedby={point === null ? undefined : tip}
        tabIndex={0}
        onPointerMove={onMove}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={onKey}
        className="relative h-[120px] rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
      >
        <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" overflow="visible" className="block h-full w-full">
          <path d={`M0 0H${W}M0 ${H}H${W}`} fill="none" stroke="var(--line)" vectorEffect="non-scaling-stroke" />
          <Lines points={values} scale={scale} invert={invert} split={split} />
        </svg>
        {point !== null && (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-ink3" style={{ left: `${(point / last) * 100}%` }} />
            <span
              id={tip}
              role="status"
              className="pointer-events-none absolute top-1 z-10 flex flex-col whitespace-nowrap rounded-md border border-line2 bg-panel px-2 py-1"
              style={point > last / 2 ? { right: `calc(${100 - (point / last) * 100}% + 8px)` } : { left: `calc(${(point / last) * 100}% + 8px)` }}
            >
              <span className="text-ink2">{day(point)}</span>
              <span className="text-xs font-medium text-ink">
                {show(values[point])} {unit}
              </span>
            </span>
          </>
        )}
      </div>
      <span />
      <div aria-hidden className="flex justify-between gap-2 whitespace-nowrap">
        <span>{day(0)}</span>
        {split && <span>{day(PERIOD_DAYS)}</span>}
        <span>{day(last)}</span>
      </div>
    </div>
  );
}
