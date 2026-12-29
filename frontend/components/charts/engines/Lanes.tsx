"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { compactNumber, formatNumber } from "@/lib/reports/meta";
import { useTip } from "@/components/reports/kit";
import { longDate, minorIndex, percentText, runsOfValues, scaleFor, shareLine, shareSplit, shortDate, stackDays, trimmed, type Scale, type StackedDay } from "./math";
import { Icon, Legend, NoData, TipBody, type EngineSeries } from "./parts";

/**
 * Series of very different sizes, day by day (Google's clicks and Bing's), drawn so each one's trend can
 * be read. Stacked on one scale, a series that's 5% of the total is a sliver whose line lies on top of the
 * other's: that is what this replaces wherever Google and Bing are shown together.
 *
 *   mode "values"  each series in its own lane, on its own scale from 0, under one date axis. Each lane's
 *                  header writes the series' name and total, so sizes are read from the numbers, never
 *                  from the lanes' heights.
 *   mode "share"   the smallest series' share of each day, as a line on a scale that fits it, with its
 *                  share of the whole period as a dashed line. The legend gives every series' share.
 *
 * A day a series has no value for is a gap in its lane (and in the share line), never a 0. Pointing at the
 * chart, or the arrow keys once it has focus, shows that day in every lane: each value, its share and the
 * total.
 */

export interface LanesProps<T extends { date: string }> {
  /** One point per day, oldest first: { date: "2026-11-24", google: 120, bing: 14 }. */
  points: readonly T[];
  /** The series, top lane first. "share" needs two or more. */
  series: readonly EngineSeries[];
  mode?: "values" | "share";
  /** The chart's name for screen readers, e.g. "Clicks per day, Google and Bing". */
  label: string;
  /** What the values count ("clicks"), for the totals and the summary. */
  unit?: string;
  format?: (value: number) => string;
  /** The whole chart's height in px, lanes and dates together. */
  height?: number;
}

/** A lane's fill: a light wash of its colour, under a 2 px line (lighter under a share line, which reads as a line). */
const FILL = 0.24;
const SHARE_FILL = 0.1;
/** px: a lane's header, the space between lanes, the dates under the last one. */
const HEAD = 18;
const GAP = 10;
const AXIS = 22;

interface Lane {
  series: EngineSeries;
  values: (number | null)[];
  scale: Scale;
  head: ReactNode;
  tick: (v: number) => string;
  /** A dashed line across the lane (the share line's whole-period share). */
  mark?: number;
}

export function Lanes<T extends { date: string }>({ points, series, mode = "values", label, unit, format = formatNumber, height }: LanesProps<T>) {
  const tip = useTip();
  const [at, setAt] = useState<number | null>(null);
  const summaryId = useId();
  const chart = mode === "share" ? "share-line" : "engine-lanes";
  const days: StackedDay[] = stackDays(points, series.map((s) => s.key), true);
  const n = days.length;
  const units = unit ? ` ${unit}` : "";
  const sums = series.map((_, k) => days.reduce((sum, d) => sum + (d.values[k] ?? 0), 0));
  const total = sums.reduce((sum, v) => sum + v, 0);
  const shares = shareSplit(sums);
  const minor = minorIndex(sums);

  let lanes: Lane[];
  if (mode === "share") {
    const line = series.length > 1 ? shareLine(days, minor) : [];
    const known = line.filter((v): v is number => v !== null);
    if (!known.length || total <= 0) return <NoData chart={chart} label={label} />;
    const s = series[minor];
    const period = (100 * sums[minor]) / total;
    lanes = [
      {
        series: s,
        values: line,
        scale: scaleFor([...known, period], 0, 2),
        tick: (v) => `${trimmed(v)}%`,
        mark: period,
        head: (
          <>
            <Icon>{s.icon}</Icon>
            <span>{s.label}&apos;s share of each day</span>
            <span className="ml-auto inline-flex items-center gap-1.5">
              <span aria-hidden className="w-3 border-t-2 border-dashed" style={{ borderColor: s.color }} />
              <span className="tabular-nums text-ink">{percentText(period)}</span> overall
            </span>
          </>
        ),
      },
    ];
  } else {
    if (!series.length || days.every((d) => d.empty)) return <NoData chart={chart} label={label} />;
    lanes = series.map((s, k) => {
      const values = days.map((d) => d.values[k]);
      return {
        series: s,
        values,
        scale: scaleFor(values.filter((v): v is number => v !== null), 0, 2),
        tick: compactNumber,
        head: (
          <>
            <Icon>{s.icon}</Icon>
            <span>{s.label}</span>
            <span className="tabular-nums text-ink">
              {format(sums[k])}
              {units}
            </span>
            {series.length > 1 && <span className="tabular-nums">({percentText(shares[k])})</span>}
          </>
        ),
      };
    });
  }

  const count = lanes.length;
  const full = height ?? (count > 1 ? 190 : 170);
  const laneH = Math.max(40, (full - AXIS - count * HEAD - (count - 1) * GAP) / count);
  const boxH = count * (HEAD + laneH) + (count - 1) * GAP + AXIS;
  const x = (i: number) => (n === 1 ? 50 : (100 * i) / (n - 1));
  const yOf = (scale: Scale) => (v: number) => 100 - (100 * Math.min(Math.max(v, 0), scale.hi)) / scale.hi;

  const draw = (lane: Lane, k: number) => {
    const y = yOf(lane.scale);
    const color = lane.series.color;
    const wash = lane.mark === undefined ? FILL : SHARE_FILL;
    const fills: ReactNode[] = [];
    const lines: ReactNode[] = [];
    for (const [from, to] of runsOfValues(lane.values)) {
      if (from === to) {
        // A day on its own: a narrow column.
        const half = n === 1 ? 50 : Math.min(50 / (n - 1), 1.5);
        const left = Math.max(0, x(from) - half);
        const right = Math.min(100, x(from) + half);
        const top = y(lane.values[from]!);
        fills.push(<rect key={`f${k}-${from}`} x={left} width={right - left} y={top} height={100 - top} fill={color} fillOpacity={wash} />);
        lines.push(<line key={`l${k}-${from}`} x1={left} x2={right} y1={top} y2={top} stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />);
        continue;
      }
      const run = lane.values.slice(from, to + 1).map((v, j) => `${x(from + j).toFixed(2)} ${y(v!).toFixed(2)}`);
      fills.push(<path key={`f${k}-${from}`} d={`M ${run.join(" L ")} L ${x(to).toFixed(2)} 100 L ${x(from).toFixed(2)} 100 Z`} fill={color} fillOpacity={wash} />);
      lines.push(<path key={`l${k}-${from}`} d={`M ${run.join(" L ")}`} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />);
    }
    return { fills, lines, y };
  };

  // Each series' value and share on a day, for the tooltip and for screen readers.
  const split = (d: StackedDay) => d.total > 0 && d.values.every((v) => v !== null);
  const dayText = (d: StackedDay) =>
    `${longDate(d.date)}: ${series
      .map((s, k) => `${s.label} ${d.values[k] === null ? "no data" : format(d.values[k]!)}${split(d) && series.length > 1 ? ` (${percentText(d.shares[k])})` : ""}`)
      .join(", ")}${series.length > 1 ? `. Total ${format(d.total)}${units}` : units}.`;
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
            sub: split(d) && series.length > 1 ? percentText(d.shares[k]) : undefined,
          })),
          ...(series.length > 1 ? [{ label: "Total", value: `${format(d.total)}${units}` }] : []),
        ]}
        note={d.values.some((v) => v === null) && series.length > 1 ? "A missing value is left as a gap, not counted as 0." : undefined}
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

  const missing = series
    .map((s, k) => ({ s, gaps: days.filter((d) => d.values[k] === null).length }))
    .filter((m) => m.gaps > 0 && m.gaps < n)
    .map((m) => `${m.s.label} has no data for ${m.gaps === 1 ? "one day" : `${m.gaps} days`}, left as ${m.gaps === 1 ? "a gap" : "gaps"}.`);
  const parts = series.map((s, k) => `${s.label} ${format(sums[k])}${units}${series.length > 1 ? ` (${percentText(shares[k])})` : ""}`).join(", ");
  const range = `${longDate(days[0].date)} to ${longDate(days[n - 1].date)}`;
  const known = lanes[0].values.filter((v): v is number => v !== null);
  const summary =
    mode === "share"
      ? `${label}, ${range}. ${series[minor].label}'s share of each day's ${unit ?? "total"} runs from ${percentText(Math.min(...known))} to ${percentText(Math.max(...known))}. Over the whole period: ${parts}.`
      : `${label}, ${range}. ${count > 1 ? "Each on its own scale. " : ""}${parts}.${count > 1 ? ` Total ${format(total)}${units}.` : ""}`;
  const fullSummary = `${summary}${missing.length ? ` ${missing.join(" ")}` : ""} With the chart focused, the arrow keys read each day.`;

  const ticks = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  const shown = at !== null && at < n ? days[at] : null;

  return (
    <div data-chart={chart} className="min-w-0">
      {mode === "share" && (
        <div className="mb-2">
          <Legend series={series} shape="square" extra={(_, k) => percentText(shares[k])} />
        </div>
      )}
      <div ref={tip.box} className="relative" style={{ height: boxH }}>
        {lanes.map((lane, k) => {
          const { fills, lines, y } = draw(lane, k);
          const top = k * (HEAD + laneH + GAP);
          const v = shown ? lane.values[at!] : null;
          return (
            <div key={lane.series.key} data-lane={lane.series.key} className="absolute inset-x-0" style={{ top, height: HEAD + laneH }}>
              <div className="flex h-[18px] items-center gap-1.5 pl-11 pr-2 text-[11px] leading-none whitespace-nowrap text-ink2">{lane.head}</div>
              <div className="absolute inset-x-0 bottom-0" style={{ height: laneH }}>
                {lane.scale.ticks.map((t) => (
                  <span key={t} aria-hidden className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none tabular-nums text-ink3" style={{ top: `${y(t)}%` }}>
                    {lane.tick(t)}
                  </span>
                ))}
                <div className="absolute inset-y-0 left-11 right-2">
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
                    {lane.scale.ticks.map((t) => (
                      <line key={t} x1={0} x2={100} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-line2" : "stroke-line"} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    ))}
                    {fills}
                    {lines}
                    {lane.mark !== undefined && (
                      <line x1={0} x2={100} y1={y(lane.mark)} y2={y(lane.mark)} stroke={lane.series.color} strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
                    )}
                    {shown && <line x1={x(at!)} x2={x(at!)} y1={0} y2={100} className="stroke-ink3" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
                  </svg>
                  {v !== null && v !== undefined && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel"
                      style={{ left: `${x(at!)}%`, top: `${y(v)}%`, backgroundColor: lane.series.color }}
                    />
                  )}
                  {lane.values.every((value) => value === null) && <p className="absolute inset-0 grid place-items-center text-[11px] text-ink3">No {lane.series.label} data</p>}
                </div>
              </div>
            </div>
          );
        })}
        <div
          role="img"
          aria-label={label}
          aria-describedby={summaryId}
          tabIndex={0}
          className="absolute left-11 right-2 top-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
          style={{ bottom: AXIS }}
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
        />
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
        {fullSummary}
      </p>
      <p aria-live="polite" className="sr-only">
        {shown ? dayText(shown) : ""}
      </p>
    </div>
  );
}
