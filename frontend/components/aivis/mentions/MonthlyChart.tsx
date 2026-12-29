"use client";

import { useId, useRef, useState } from "react";
import { useWidth } from "@/components/reports/kit";
import type { MentionPlatform } from "@/lib/geo/mentions/types";

/**
 * Monthly values as lines on one axis, drawn in SVG: 2px lines, a crosshair that snaps to the month, one
 * tooltip listing every series, a legend for two series and none for one, the last value labelled. The
 * same readout works from the keyboard (arrow keys on the focused chart). Colours follow the platform,
 * never its place in the list. Values are always reachable as a table: callers show one.
 */

export interface MonthlySeries {
  key: string;
  label: string;
  /** One of the design's series colours. */
  color: string;
  points: { year: number; month: number; value: number }[];
}

/** The two platforms' fixed colours: a platform keeps its colour whichever is shown. */
export const PLATFORM_COLOR: Record<MentionPlatform, string> = { google: "var(--s1)", chat_gpt: "var(--s2)" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (year: number, month: number) => `${MONTHS[month - 1] ?? month} ${String(year).slice(2)}`;
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k` : String(n));

const key = (p: { year: number; month: number }) => p.year * 12 + p.month;

export function MonthlyChart({ series, height = 220, label, unit }: { series: MonthlySeries[]; height?: number; label: string; unit: string }) {
  const m = { top: 12, right: 44, bottom: 22, left: 40 };
  const id = useId();
  const ref = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<number | null>(null);
  // Drawn at the width it really has: scaling a fixed viewBox made the labels huge on a wide card.
  const [box, measured] = useWidth();
  const width = Math.max(240, measured || 640);

  const all = new Map<number, { year: number; month: number }>();
  for (const s of series) for (const p of s.points) all.set(key(p), { year: p.year, month: p.month });
  const months = [...all.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  const peak = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.value)));
  // A round top, so the gridlines read as numbers.
  const mag = 10 ** Math.floor(Math.log10(peak));
  const top = Math.ceil(peak / mag) * mag;
  const iw = width - m.left - m.right;
  const ih = height - m.top - m.bottom;
  const x = (i: number) => m.left + (months.length > 1 ? (i / (months.length - 1)) * iw : iw / 2);
  const y = (v: number) => m.top + ih - (v / top) * ih;
  const indexOf = new Map(months.map((p, i) => [key(p), i]));

  const move = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r?.width || !months.length) return;
    const px = ((clientX - r.left) / r.width) * width;
    const i = months.length > 1 ? Math.round(((px - m.left) / iw) * (months.length - 1)) : 0;
    setAt(Math.max(0, Math.min(months.length - 1, i)));
  };

  if (!months.length) return null;
  const hover = at != null ? months[Math.min(at, months.length - 1)] : null;
  const hoverX = at != null ? x(Math.min(at, months.length - 1)) : 0;
  const leftPct = (hoverX / width) * 100;
  // As many month labels as fit (about 56px each), counted back from the last one so it's always there.
  const every = Math.max(1, Math.ceil(months.length / Math.max(2, Math.floor(iw / 56))));

  return (
    <div ref={box} className="relative">
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-4 text-[11px] text-ink2" aria-hidden>
          {series.map((s) => (
            <li key={s.key} className="inline-flex items-center gap-1.5">
              <span className="h-[3px] w-3 rounded-sm" style={{ backgroundColor: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <svg
        ref={ref}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        className="block max-w-full touch-pan-y rounded-sm text-[11px] focus-visible:outline-2 focus-visible:outline-acc"
        role="img"
        aria-label={label}
        aria-describedby={id}
        tabIndex={0}
        onPointerMove={(e) => move(e.clientX)}
        onPointerDown={(e) => move(e.clientX)}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            setAt((cur) => {
              const base = cur ?? (e.key === "ArrowRight" ? -1 : months.length);
              return Math.max(0, Math.min(months.length - 1, base + (e.key === "ArrowRight" ? 1 : -1)));
            });
          }
        }}
      >
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={m.left} x2={width - m.right} y1={y(top * t)} y2={y(top * t)} strokeWidth={1} stroke="var(--line)" />
            <text x={m.left - 6} y={y(top * t) + 4} textAnchor="end" fill="var(--ink3)">
              {short(top * t)}
            </text>
          </g>
        ))}
        {months.map((p, i) =>
          (months.length - 1 - i) % every === 0 ? (
            <text key={key(p)} x={x(i)} y={height - 6} textAnchor="middle" fill="var(--ink3)">
              {monthName(p.year, p.month)}
            </text>
          ) : null,
        )}
        {hover && <line x1={hoverX} x2={hoverX} y1={m.top} y2={m.top + ih} strokeWidth={1} stroke="var(--ink3)" />}
        {series.map((s) => {
          const pts = [...s.points].sort((a, b) => key(a) - key(b));
          const d = pts.map((p, i) => `${i ? "L" : "M"}${x(indexOf.get(key(p)) ?? 0).toFixed(1)} ${y(p.value).toFixed(1)}`).join(" ");
          const end = pts[pts.length - 1];
          const shown = hover ? pts.find((p) => key(p) === key(hover)) : null;
          return (
            <g key={s.key}>
              <path d={d} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" stroke={s.color} />
              {end && (
                <text x={x(indexOf.get(key(end)) ?? 0) + 6} y={y(end.value) + 4} fill="var(--ink)" fontWeight={600}>
                  {short(end.value)}
                </text>
              )}
              {shown && <circle cx={x(indexOf.get(key(shown)) ?? 0)} cy={y(shown.value)} r={4} strokeWidth={2} stroke="var(--panel)" fill={s.color} />}
            </g>
          );
        })}
      </svg>
      <p id={id} className="sr-only">
        Use the left and right arrow keys to read each month. The same numbers are in the table.
      </p>
      {hover && (
        <div
          className="pointer-events-none absolute top-8 z-10 min-w-32 rounded-lg border border-line2 bg-panel px-2.5 py-1.5 text-xs shadow-lg"
          style={leftPct > 60 ? { right: `${100 - leftPct + 2}%` } : { left: `${leftPct + 2}%` }}
          role="status"
        >
          <p className="text-[11px] text-ink2">{monthName(hover.year, hover.month)}</p>
          {series.map((s) => {
            const p = s.points.find((v) => key(v) === key(hover));
            return (
              <p key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden className="h-[3px] w-3 rounded-sm" style={{ backgroundColor: s.color }} />
                <b className="text-ink tabular-nums">{p ? p.value.toLocaleString("en-US") : "—"}</b>
                <span className="text-ink2">{series.length > 1 ? s.label : unit}</span>
              </p>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A month per column. The months go on two or more lines when they don't fit on one, so none are cut off. */
export function MonthRow({ label, months }: { label: string; months: { year: number; month: number; value: number }[] }) {
  const [box, width] = useWidth();
  const rows = [...months].sort((a, b) => key(a) - key(b)).map((m) => ({ id: key(m), name: monthName(m.year, m.month), value: m.value.toLocaleString("en-US") }));
  // Room for the longest text of a column at 11px (about 6.4px a character), and its padding.
  const cell = Math.max(6, ...rows.map((r) => r.value.length)) * 6.4 + 10;
  const perLine = width ? Math.max(1, Math.floor((width - 24) / cell)) : rows.length;
  const size = Math.ceil(rows.length / Math.ceil(rows.length / perLine));
  const lines = Array.from({ length: Math.ceil(rows.length / size) || 0 }, (_, i) => rows.slice(i * size, (i + 1) * size));
  return (
    <div ref={box} className="flex flex-col">
      {lines.map((line, i) => (
        <table key={line[0].id} className="rn-tbl table-fixed text-right tabular-nums">
          <caption className="sr-only">{`${label} by month${lines.length > 1 ? ` (${i + 1} of ${lines.length})` : ""}`}</caption>
          <thead>
            <tr>
              {Array.from({ length: size }, (_, c) => (
                <th key={c} scope="col" className="px-1! text-right first:pl-3! last:pr-3!">
                  {line[c]?.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {Array.from({ length: size }, (_, c) => (
                <td key={c} className="px-1! text-[11px] first:pl-3! last:pr-3!">
                  {line[c]?.value}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      ))}
    </div>
  );
}
