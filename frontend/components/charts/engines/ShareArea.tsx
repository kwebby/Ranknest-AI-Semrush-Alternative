"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { compactNumber, formatNumber } from "@/lib/reports/meta";
import { useTip } from "@/components/reports/kit";
import { longDate, percentText, runsOf, scaleFor, shareSplit, shortDate, stackDays, type StackedDay } from "./math";
import { Legend, NoData, TipBody, type EngineSeries } from "./parts";

/**
 * Each series' share of a whole, day by day, as bands that fill 0 to 100% (or, with `absolute`, the raw
 * values stacked on one scale from 0). A day with nothing to share is a gap, never a guess. Pointing at
 * the chart, or the arrow keys once it has focus, shows a day: each value, its share and the total.
 */

export interface ShareAreaProps<T extends { date: string }> {
  /** One point per day, oldest first: { date: "2026-11-24", google: 120, bing: 14 }. A missing value counts as none. */
  points: readonly T[];
  /** 2 to 5 series, bottom band first. */
  series: readonly EngineSeries[];
  /** Stack the raw values instead of each day's shares. */
  absolute?: boolean;
  /** The chart's name for screen readers, e.g. "Share of clicks by search engine". */
  label: string;
  /** What the values count ("clicks"), for the total and the summary. */
  unit?: string;
  format?: (value: number) => string;
  height?: number;
}

/** A band's fill: a light wash of its colour, under a 2 px line. */
const FILL = 0.24;

export function ShareArea<T extends { date: string }>({ points, series, absolute = false, label, unit, format = formatNumber, height = 180 }: ShareAreaProps<T>) {
  const tip = useTip();
  const [at, setAt] = useState<number | null>(null);
  const summaryId = useId();
  const days = stackDays(points, series.map((s) => s.key), absolute);
  if (!series.length || days.every((d) => d.empty)) return <NoData chart="share-area" label={label} />;

  const n = days.length;
  const scale = absolute ? scaleFor(days.map((d) => d.total), 0, 2) : { lo: 0, hi: 1, ticks: [0, 0.5, 1] };
  const x = (i: number) => (n === 1 ? 50 : (100 * i) / (n - 1));
  const y = (v: number) => 100 - (100 * Math.min(v, scale.hi)) / scale.hi;
  const below = (d: StackedDay, k: number) => (k ? d.tops[k - 1] : 0);
  // With shares, the top band always ends at 100%: the chart's own edge, so it gets no line.
  const lined = (k: number) => absolute || k < series.length - 1;
  const units = unit ? ` ${unit}` : "";

  const fills: ReactNode[] = [];
  const lines: ReactNode[] = [];
  for (const [from, to] of runsOf(days)) {
    if (from === to) {
      // A day on its own: a narrow column.
      const half = n === 1 ? 50 : Math.min(50 / (n - 1), 1.5);
      const left = Math.max(0, x(from) - half);
      const right = Math.min(100, x(from) + half);
      series.forEach((s, k) => {
        const d = days[from];
        fills.push(<rect key={`f${from}-${k}`} x={left} width={right - left} y={y(d.tops[k])} height={y(below(d, k)) - y(d.tops[k])} fill={s.color} fillOpacity={FILL} />);
        if (lined(k)) lines.push(<line key={`l${from}-${k}`} x1={left} x2={right} y1={y(d.tops[k])} y2={y(d.tops[k])} stroke={s.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />);
      });
      continue;
    }
    const run = days.slice(from, to + 1).map((d, j) => ({ d, at: x(from + j).toFixed(2) }));
    series.forEach((s, k) => {
      const upper = run.map(({ d, at }) => `${at} ${y(d.tops[k]).toFixed(2)}`);
      const lower = run.map(({ d, at }) => `${at} ${y(below(d, k)).toFixed(2)}`).reverse();
      fills.push(<path key={`f${from}-${k}`} d={`M ${upper.join(" L ")} L ${lower.join(" L ")} Z`} fill={s.color} fillOpacity={FILL} />);
      if (lined(k)) lines.push(<path key={`l${from}-${k}`} d={`M ${upper.join(" L ")}`} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />);
    });
  }

  const emptyNote = (d: StackedDay) => (d.values.every((v) => v === null) ? "No data for this day." : `No ${unit ?? "values"} this day, so no shares.`);
  const dayText = (d: StackedDay) =>
    `${longDate(d.date)}: ${series
      .map((s, k) => `${s.label} ${d.values[k] === null ? "no data" : format(d.values[k]!)}${d.shares.length ? ` (${percentText(d.shares[k])})` : ""}`)
      .join(", ")}. Total ${format(d.total)}${units}.`;
  const info = (d: StackedDay) => ({
    title: (
      <TipBody
        title={longDate(d.date)}
        rows={[
          ...series.map((s, k) => ({
            color: s.color,
            icon: s.icon,
            label: s.label,
            value: d.values[k] === null ? "No data" : format(d.values[k]!),
            sub: d.shares.length ? percentText(d.shares[k]) : undefined,
          })),
          { label: "Total", value: `${format(d.total)}${units}` },
        ]}
        note={d.empty ? emptyNote(d) : undefined}
      />
    ),
  });
  const show = (i: number, plot: DOMRect) => {
    setAt(i);
    tip.showAt(plot.left + (x(i) / 100) * plot.width, plot.top, plot.bottom, info(days[i]));
  };
  const hide = () => {
    setAt(null);
    tip.hide();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = at ?? n - 1;
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, ArrowDown: from - 1, ArrowUp: from + 1, Home: 0, End: n - 1, PageUp: from - 7, PageDown: from + 7 }[e.key];
    if (e.key === "Escape") return hide();
    if (to === undefined) return;
    e.preventDefault();
    show(Math.max(0, Math.min(n - 1, to)), e.currentTarget.getBoundingClientRect());
  };

  // The whole period, for the legend and the summary.
  const sums = series.map((_, k) => days.reduce((sum, d) => sum + (d.values[k] ?? 0), 0));
  const total = sums.reduce((sum, v) => sum + v, 0);
  const shares = shareSplit(sums);
  const gaps = days.filter((d) => d.empty).length;
  const summary =
    `${label}, ${longDate(days[0].date)} to ${longDate(days[n - 1].date)}. ` +
    `${series.map((s, k) => `${s.label} ${format(sums[k])}${units} (${percentText(shares[k])})`).join(", ")}. Total ${format(total)}${units}.` +
    (gaps ? ` ${gaps === 1 ? "One day has" : `${gaps} days have`} no ${absolute ? "data" : (unit ?? "values")} and ${gaps === 1 ? "is" : "are"} left as a gap.` : "") +
    " With the chart focused, the arrow keys read each day.";

  const ticks = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  const shown = at !== null && at < n ? days[at] : null;

  return (
    <div data-chart="share-area" className="min-w-0">
      <div className="mb-2">
        <Legend series={series} shape="square" extra={(_, k) => (absolute ? format(sums[k]) : percentText(shares[k]))} />
      </div>
      <div ref={tip.box} className="relative" style={{ height }}>
        {scale.ticks.map((v) => (
          <span key={v} aria-hidden className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none tabular-nums text-ink3" style={{ top: `calc(8px + (100% - 30px) * ${1 - v / scale.hi})` }}>
            {absolute ? compactNumber(v) : `${Math.round(v * 100)}%`}
          </span>
        ))}
        <div
          role="img"
          aria-label={label}
          aria-describedby={summaryId}
          tabIndex={0}
          className="absolute bottom-[22px] left-11 right-2 top-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            if (!r.width) return;
            const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
            if (i !== at) show(i, r);
          }}
          onPointerLeave={hide}
          onFocus={(e) => show(at ?? n - 1, e.currentTarget.getBoundingClientRect())}
          onBlur={hide}
          onKeyDown={onKey}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            {[0, 50, 100].map((gy) => (
              <line key={gy} x1={0} x2={100} y1={gy} y2={gy} className={gy === 100 ? "stroke-line2" : "stroke-line"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {fills}
            {lines}
            {shown && <line x1={x(at!)} x2={x(at!)} y1={0} y2={100} className="stroke-ink3" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          {shown &&
            !shown.empty &&
            series.map((s, k) =>
              lined(k) ? (
                <span
                  key={s.key}
                  aria-hidden
                  className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel"
                  style={{ left: `${x(at!)}%`, top: `${y(shown.tops[k])}%`, backgroundColor: s.color }}
                />
              ) : null,
            )}
        </div>
        <div aria-hidden className="absolute bottom-0 left-11 right-2 h-4 text-[11px] leading-4 text-ink3">
          {ticks.map((i) => (
            <span
              key={i}
              className={`absolute whitespace-nowrap ${n === 1 ? "-translate-x-1/2" : i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: `${x(i)}%` }}
            >
              {shortDate(days[i].date)}
            </span>
          ))}
        </div>
        {tip.card}
      </div>
      <p id={summaryId} className="sr-only">
        {summary}
      </p>
      <p aria-live="polite" className="sr-only">
        {shown ? dayText(shown) : ""}
      </p>
    </div>
  );
}
