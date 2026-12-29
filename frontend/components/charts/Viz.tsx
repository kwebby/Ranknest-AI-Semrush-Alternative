"use client";

import { useState, type ReactNode } from "react";
import { compactNumber, formatNumber } from "@/lib/reports/meta";

/**
 * The hand-rolled SVG chart kit the report/SEO/GEO screens are built from.
 *
 * These are deliberately NOT chart.js (see components/charts/Charts.tsx for that one):
 * they render inline SVG with Tailwind stroke/fill classes so they theme themselves in
 * dark mode and cost nothing at runtime. Every one degrades to <NoData /> rather than
 * throwing on an empty series.
 *
 * Every colour is one of the design's, so charts follow the theme. Text is never in a series colour.
 */

export { compactNumber, formatNumber };

/** Series colours, always used in this order. There are only five: put anything after them under "Other" (OTHER). */
export const PALETTE = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];
export const OTHER = "var(--ref)";

export interface LabelCount {
  label: string;
  count: number;
}

function NoData() {
  return <p className="py-6 text-center text-xs text-ink3">No data</p>;
}

export function Stat({
  label,
  value,
  delta,
  hint,
  icon,
}: {
  label: string;
  value: ReactNode;
  delta?: number | null;
  hint?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-line bg-panel px-4 py-3">
      <div className="flex items-center gap-1.5 text-[11px] leading-4 text-ink2 [&_svg]:h-3.5 [&_svg]:w-3.5">
        {icon}
        {label}
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-[20px] font-semibold leading-[26px] text-ink">{value}</span>
        {delta != null && delta !== 0 && (
          <span className={`text-xs font-medium ${delta > 0 ? "text-acc-ink" : "text-bad"}`}>
            <span aria-hidden>{delta > 0 ? "▲" : "▼"}</span>
            <span className="sr-only">{delta > 0 ? "Up" : "Down"}</span> {Math.abs(delta)}%
          </span>
        )}
      </div>
      {hint && <div className="mt-0.5 truncate text-[11px] leading-4 text-ink3">{hint}</div>}
    </div>
  );
}

export function BarList({
  data,
  color = PALETTE[0],
  unit = "",
  max,
}: {
  data: LabelCount[];
  color?: string;
  unit?: string;
  max?: number;
}) {
  const total = data.reduce((sum, d) => sum + d.count, 0) || 1;
  const peak = max ?? Math.max(1, ...data.map((d) => d.count));
  if (!data.length) return <NoData />;
  return (
    <div className="space-y-2">
      {data.map((d) => (
        <div key={d.label} className="text-xs">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="truncate capitalize text-ink">{d.label}</span>
            <span className="shrink-0 tabular-nums text-ink2">
              <span className="text-ink3">{Math.round((d.count / total) * 100)}%</span>
              {" · "}
              <span className="font-semibold text-ink">
                {compactNumber(d.count)}
                {unit}
              </span>
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-sm bg-raise">
            <div
              className="h-full rounded-sm"
              style={{ width: `${Math.max(2, (d.count / peak) * 100)}%`, backgroundColor: color }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Donut({ data, size = 132 }: { data: LabelCount[]; size?: number }) {
  const total = data.reduce((sum, d) => sum + d.count, 0);
  if (!total) return <NoData />;
  const radius = size / 2 - 8;
  const circumference = 2 * Math.PI * radius;
  // Five colours at most. When there are more than six, the rest share one "Other" slice, so the ring adds up to 100%.
  const rest = data.length > 6 ? data.slice(5) : [];
  const slices = [
    ...data.slice(0, rest.length ? 5 : 6).map((d, i) => ({ ...d, color: PALETTE[i] ?? OTHER })),
    ...(rest.length ? [{ label: `Other (${rest.length})`, count: rest.reduce((sum, d) => sum + d.count, 0), color: OTHER }] : []),
  ];
  const gap = slices.length > 1 ? 2 : 0;
  let offset = 0;
  const arcs = slices.map((d) => {
    const length = (d.count / total) * circumference;
    const arc = (
      <circle
        key={d.label}
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={d.color}
        strokeWidth={12}
        strokeDasharray={`${Math.max(0.5, length - gap)} ${circumference}`}
        strokeDashoffset={-offset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      >
        <title>{`${d.label}: ${formatNumber(d.count)} (${Math.round((d.count / total) * 100)}%)`}</title>
      </circle>
    );
    offset += length;
    return arc;
  });

  return (
    <div className="flex items-center gap-4">
      <svg width={size} height={size} className="shrink-0" role="img" aria-label={slices.map((d) => `${d.label} ${Math.round((d.count / total) * 100)}%`).join(", ")}>
        {arcs}
      </svg>
      <ul className="min-w-0 flex-1 space-y-1">
        {slices.map((d) => (
          <li key={d.label} className="flex items-center justify-between gap-2 text-xs">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: d.color }} />
              <span className="truncate capitalize text-ink">{d.label}</span>
            </span>
            <span className="shrink-0 tabular-nums text-ink2">{Math.round((d.count / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Point on a circle, measured in degrees counter-clockwise from 3 o'clock. */
function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy - r * Math.sin(rad)];
}

function arcPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const [x1, y1] = polar(cx, cy, r, from);
  const [x2, y2] = polar(cx, cy, r, to);
  return `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`;
}

export function Gauge({
  value,
  max = 100,
  label,
  band,
}: {
  value: number;
  max?: number;
  label?: string;
  band?: string;
}) {
  const pct = Math.max(0, Math.min(1, value / max));
  const color = value / max >= 0.66 ? "var(--ok)" : value / max >= 0.4 ? "var(--mid)" : "var(--bad)";
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 180 104" className="w-full max-w-[220px]">
        <path
          d={arcPath(90, 92, 74, 180, 0)}
          fill="none"
          className="stroke-line"
          strokeWidth={10}
          strokeLinecap="round"
        />
        {pct > 0 && (
          <path
            d={arcPath(90, 92, 74, 180, 180 - 180 * pct)}
            fill="none"
            stroke={color}
            strokeWidth={10}
            strokeLinecap="round"
          />
        )}
        <text
          x={90}
          y={84}
          textAnchor="middle"
          className="fill-ink"
          style={{ fontSize: 28, fontWeight: 600 }}
        >
          {Math.round(value)}
        </text>
        {band && (
          <text x={90} y={100} textAnchor="middle" className="fill-ink2" style={{ fontSize: 11, fontWeight: 500 }}>
            {band}
          </text>
        )}
      </svg>
      {label && <div className="mt-1 text-xs text-ink2">{label}</div>}
    </div>
  );
}

export interface SeriesDef {
  key: string;
  color: string;
  label: string;
}

/** How to write a chart's dates: month and day ("11-24") for daily data, year and month ("2026-11") for monthly. */
function dateLabels(points: { date: string }[]): (date: unknown) => string {
  const daily = new Set(points.map((p) => String(p.date).slice(0, 7))).size <= points.length / 2;
  return (date) => (daily ? String(date ?? "").slice(5, 10) : String(date ?? "").slice(0, 7));
}

/** The next round number up, for the top of a scale: 1, 2, 2.5, 5 or 10 times a power of ten. */
function niceTop(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return (([1, 2, 2.5, 5, 10].find((m) => m * power >= value) ?? 10) * power);
}

/** Lines over time on one scale, from zero. Pointing anywhere shows that date's values. One line also gets a light fill. */
export function AreaChart<T extends { date: string }>({
  points,
  series,
  height = 150,
}: {
  points: T[];
  series: SeriesDef[];
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return <NoData />;
  const n = points.length;
  const at = (p: T, key: string) => Number((p as Record<string, unknown>)[key]) || 0;
  const top = niceTop(Math.max(1, ...series.flatMap((s) => points.map((p) => at(p, s.key)))));
  const x = (i: number) => (100 * i) / (n - 1);
  const y = (v: number) => 100 - (100 * v) / top;
  const line = (key: string) => points.map((p, i) => `${i ? "L" : "M"} ${x(i).toFixed(2)} ${y(at(p, key)).toFixed(2)}`).join(" ");
  const ticks = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  const shown = hover !== null && hover < n ? hover : null;
  const first = points[0], last = points[n - 1];
  const dateLabel = dateLabels(points);

  return (
    <div>
      {series.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: s.color }} /> {s.label}
            </span>
          ))}
        </div>
      )}
      <div
        className="relative"
        style={{ height }}
        role="img"
        aria-label={series.map((s) => `${s.label}: ${compactNumber(at(first, s.key))} on ${first.date}, ${compactNumber(at(last, s.key))} on ${last.date}`).join(". ")}
      >
        {[top, top / 2, 0].map((v) => (
          <span key={v} className="absolute left-0 w-9 -translate-y-1/2 text-right text-[11px] leading-none tabular-nums text-ink3" style={{ top: `calc(8px + (100% - 30px) * ${1 - v / top})` }}>
            {compactNumber(v)}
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
            {series.length === 1 && <path d={`${line(series[0].key)} L 100 100 L 0 100 Z`} fill={series[0].color} fillOpacity={0.1} />}
            {series.map((s) => (
              <path key={s.key} d={line(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            ))}
            {shown !== null && <line x1={x(shown)} x2={x(shown)} y1={0} y2={100} className="stroke-ink3" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          {shown !== null && (
            <>
              {series.map((s) => (
                <span
                  key={s.key}
                  className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel"
                  style={{ left: `${x(shown)}%`, top: `${y(at(points[shown], s.key))}%`, backgroundColor: s.color }}
                />
              ))}
              <div
                className="pointer-events-none absolute z-20 whitespace-nowrap rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs shadow-lg"
                style={{ top: 0, ...(x(shown) > 50 ? { right: `calc(${100 - x(shown)}% + 10px)` } : { left: `calc(${x(shown)}% + 10px)` }) }}
              >
                <div className="text-[11px] text-ink2">{points[shown].date}</div>
                {series.map((s) => (
                  <div key={s.key} className="mt-0.5 flex items-center gap-1.5 text-ink">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
                    {s.label} <span className="ml-auto pl-3 font-semibold tabular-nums">{formatNumber(at(points[shown], s.key))}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="absolute bottom-0 left-11 right-2 h-4 text-[11px] leading-4 text-ink3" aria-hidden>
          {ticks.map((i) => (
            <span
              key={i}
              className={`absolute whitespace-nowrap ${i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: `${x(i)}%` }}
            >
              {dateLabel(points[i].date)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function DivergingBars<T extends { date: string }>({
  points,
  posKey,
  negKey,
  posLabel = "New",
  negLabel = "Lost",
  height = 150,
}: {
  points: T[];
  posKey: string;
  negKey: string;
  posLabel?: string;
  negLabel?: string;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return <NoData />;
  const mid = height / 2;
  const n = points.length;
  const peak = Math.max(
    1,
    ...points.map((p) =>
      Math.max(
        Number((p as Record<string, unknown>)[posKey]) || 0,
        Number((p as Record<string, unknown>)[negKey]) || 0,
      ),
    ),
  );
  const barWidth = (600 / n) * 0.7;
  const gap = (600 / n) * 0.3;
  const h = (v: number) => (v / peak) * (mid - 10);
  const dateLabel = dateLabels(points);
  const ticks = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  const left = (i: number) => ((i + 0.5) / n) * 100;

  return (
    <div className="relative">
      <svg viewBox={`0 0 600 ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
        <line
          x1={0}
          x2={600}
          y1={mid}
          y2={mid}
          className="stroke-line2"
          strokeWidth={1}
        />
        {points.map((p, i) => {
          const x = i * (barWidth + gap) + gap / 2;
          const up = h(Number((p as Record<string, unknown>)[posKey]) || 0);
          const down = h(Number((p as Record<string, unknown>)[negKey]) || 0);
          return (
            <g key={i} opacity={hover === null || hover === i ? 1 : 0.4}>
              <rect x={x} y={mid - up} width={barWidth} height={up} fill="var(--s1)" rx={1} />
              <rect x={x} y={mid} width={barWidth} height={down} fill="var(--bad)" rx={1} />
            </g>
          );
        })}
      </svg>
      <div className="relative mt-1 h-4 text-[11px] leading-4 text-ink3">
        {ticks.map((i) => (
          <span
            key={i}
            className={`absolute whitespace-nowrap ${i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
            style={{ left: i === 0 ? 0 : i === n - 1 ? "100%" : `${left(i)}%` }}
          >
            {dateLabel(points[i].date)}
          </span>
        ))}
      </div>
      {/* transparent hit-strips: one per bar, so the tooltip tracks the nearest column */}
      <div className="absolute inset-x-0 top-0 flex" style={{ height }}>
        {points.map((_, i) => (
          <div
            key={i}
            className="h-full flex-1"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
      </div>
      {hover !== null && (
        <div
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: `${Math.max(8, Math.min(92, left(hover)))}%`, top: -2 }}
        >
          <div className="mb-0.5 text-[11px] text-ink2">
            {String(points[hover].date)}
          </div>
          <div className="flex items-center gap-2.5 text-ink">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--s1)" }} /> {posLabel}{" "}
              {compactNumber(Number((points[hover] as Record<string, unknown>)[posKey]) || 0)}
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--bad)" }} /> {negLabel}{" "}
              {compactNumber(Number((points[hover] as Record<string, unknown>)[negKey]) || 0)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export function Funnel({ steps }: { steps: { label: string; value: number }[] }) {
  const peak = Math.max(1, ...steps.map((s) => s.value));
  return (
    <div className="space-y-2">
      {steps.map((step) => (
        <div key={step.label} className="flex items-center gap-3">
          <div className="w-24 shrink-0 text-xs text-ink2">{step.label}</div>
          <div className="flex-1">
            <div
              className="mx-auto flex h-8 items-center justify-center rounded text-xs font-semibold text-ink"
              style={{ width: `${Math.max(18, (step.value / peak) * 100)}%`, backgroundColor: "color-mix(in oklab, var(--s1) 26%, var(--panel))" }}
            >
              {compactNumber(step.value)}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Histogram({ data, unit = "" }: { data: { range: string; count: number }[]; unit?: string }) {
  const peak = Math.max(1, ...data.map((d) => d.count));
  if (!data.length) return <NoData />;
  return (
    <div className="space-y-1.5">
      {data.map((d) => (
        <div key={d.range} className="flex items-center gap-2 text-xs">
          <span className="w-14 shrink-0 text-right tabular-nums text-ink2">{d.range}</span>
          <div className="h-3 flex-1 overflow-hidden rounded-sm bg-raise">
            <div className="h-full rounded-sm bg-s1" style={{ width: `${Math.max(1, (d.count / peak) * 100)}%` }} />
          </div>
          <span className="w-12 shrink-0 font-semibold tabular-nums text-ink">
            {compactNumber(d.count)}
            {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

export interface BubblePoint {
  x: number;
  y: number;
  size: number;
  label: string;
  highlight?: boolean;
}

export function BubbleChart({
  points,
  xLabel,
  yLabel,
  height = 300,
}: {
  points: BubblePoint[];
  xLabel: string;
  yLabel: string;
  height?: number;
}) {
  if (!points.length) return <NoData />;
  // Square-root scales — raw volume ranges span orders of magnitude and would
  // squash every low-volume bubble onto the axis.
  const s = (v: number) => Math.sqrt(Math.max(0, v));
  const maxX = Math.max(1, ...points.map((p) => p.x));
  const maxY = Math.max(1, ...points.map((p) => p.y));
  const maxSize = Math.max(1, ...points.map((p) => p.size));
  const px = (v: number) => 16 + (s(v) / s(maxX)) * 588;
  const py = (v: number) => height - 28 - (s(v) / s(maxY)) * (height - 16 - 28);
  const pr = (v: number) => 6 + (s(v) / s(maxSize)) * 20;

  return (
    <svg viewBox={`0 0 620 ${height}`} className="w-full" style={{ height }}>
      <line
        x1={16}
        y1={height - 28}
        x2={604}
        y2={height - 28}
        className="stroke-line"
        strokeWidth={1}
      />
      <line
        x1={16}
        y1={16}
        x2={16}
        y2={height - 28}
        className="stroke-line"
        strokeWidth={1}
      />
      {points.map((p, i) => (
        <g key={i}>
          <circle
            cx={px(p.x)}
            cy={py(p.y)}
            r={pr(p.size)}
            fill={p.highlight ? "var(--acc)" : "var(--s1)"}
            fillOpacity={p.highlight ? 0.85 : 0.3}
            stroke={p.highlight ? "var(--acc)" : "var(--s1)"}
            strokeWidth={1.5}
          />
          <text
            x={px(p.x)}
            y={py(p.y) - pr(p.size) - 3}
            textAnchor="middle"
            className="fill-ink"
            style={{ fontSize: 11, fontWeight: p.highlight ? 600 : 400 }}
          >
            {p.label}
          </text>
        </g>
      ))}
      <text x={604} y={height - 6} textAnchor="end" className="fill-ink3" style={{ fontSize: 11 }}>
        {xLabel} →
      </text>
      <text x={20} y={20} className="fill-ink3" style={{ fontSize: 11 }}>
        ↑ {yLabel}
      </text>
    </svg>
  );
}

export function Radar({ axes, size = 210 }: { axes: { label: string; value: number }[]; size?: number }) {
  const n = axes.length;
  if (!n) return <NoData />;
  const cx = size / 2;
  const cy = size / 2;
  const radius = size / 2 - 34;
  const angle = (i: number) => (2 * Math.PI * i) / n - Math.PI / 2;
  const at = (i: number, r: number): [number, number] => [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))];
  const polygon = (r: (i: number) => number) => axes.map((_, i) => at(i, r(i)).join(",")).join(" ");
  const norm = (v: number) => Math.max(0, Math.min(1, v / 100));

  return (
    <svg viewBox={`-34 0 ${size + 68} ${size}`} className="mx-auto w-full max-w-[300px]" role="img" aria-label={axes.map((a) => `${a.label} ${Math.round(a.value)}`).join(", ")}>
      {[0.25, 0.5, 0.75, 1].map((ring) => (
        <polygon
          key={ring}
          points={polygon(() => radius * ring)}
          fill="none"
          className="stroke-line"
          strokeWidth={1}
        />
      ))}
      {axes.map((_, i) => {
        const [x, y] = at(i, radius);
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            className="stroke-line"
            strokeWidth={1}
          />
        );
      })}
      <polygon
        points={polygon((i) => radius * norm(axes[i].value))}
        fill="var(--s1)"
        fillOpacity={0.14}
        stroke="var(--s1)"
        strokeWidth={2}
      />
      {axes.map((axis, i) => {
        const [dx, dy] = at(i, radius * norm(axis.value));
        const [lx, ly] = at(i, radius + 16);
        return (
          <g key={axis.label}>
            <circle cx={dx} cy={dy} r={3} fill="var(--s1)" />
            <text
              x={lx}
              y={ly}
              textAnchor={lx < cx - 6 ? "end" : lx > cx + 6 ? "start" : "middle"}
              dominantBaseline="middle"
              className="fill-ink2"
              style={{ fontSize: 10, fontWeight: 400 }}
            >
              {axis.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface LinkMapNode {
  domain: string;
  rank: number;
  spam: number;
}

export function LinkMap({ center, nodes, height = 280 }: { center: string; nodes: LinkMapNode[]; height?: number }) {
  if (!nodes.length) return <NoData />;
  const cy = height / 2 - 6;
  const span = Math.min(620, height);
  // Golden-angle spiral — spreads the nodes evenly without any layout pass.
  const placed = nodes.map((node, i) => {
    const theta = 2.39996323 * i;
    const r = 0.44 * span * Math.sqrt((i + 1) / nodes.length);
    return {
      ...node,
      x: 310 + r * Math.cos(theta),
      y: cy + r * Math.sin(theta),
      r: 3 + (Math.max(0, Math.min(100, node.rank)) / 100) * 9,
    };
  });
  const spamColor = (spam: number) => (spam >= 30 ? "var(--bad)" : spam >= 10 ? "var(--mid)" : "var(--ok)");

  return (
    <div>
      <svg viewBox={`0 0 620 ${height}`} className="w-full" style={{ height }}>
        {placed.map((node, i) => (
          <line
            key={`e${i}`}
            x1={310}
            y1={cy}
            x2={node.x}
            y2={node.y}
            className="stroke-line"
            strokeWidth={0.75}
            strokeOpacity={0.55}
          />
        ))}
        {placed.map((node, i) => (
          <circle key={`n${i}`} cx={node.x} cy={node.y} r={node.r} fill={spamColor(node.spam)} fillOpacity={0.7}>
            <title>{`${node.domain} · DR ${node.rank} · spam ${node.spam}`}</title>
          </circle>
        ))}
        <circle cx={310} cy={cy} r={16} fill="var(--acc)" />
        <text
          x={310}
          y={cy + 33}
          textAnchor="middle"
          className="fill-ink"
          style={{ fontSize: 12, fontWeight: 600, paintOrder: "stroke", stroke: "var(--panel)", strokeWidth: 4, strokeLinejoin: "round" }}
        >
          {center}
        </text>
      </svg>
      <div className="flex justify-center gap-4 text-[11px] text-ink2">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full" style={{ background: "var(--ok)" }} /> Clean
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full" style={{ background: "var(--mid)" }} /> Medium
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full" style={{ background: "var(--bad)" }} /> Toxic
        </span>
      </div>
    </div>
  );
}
