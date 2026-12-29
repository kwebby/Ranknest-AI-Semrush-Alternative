"use client";

import type { ReactNode } from "react";
import { Key } from "@/components/reports/kit";

/**
 * What the engine charts share: the series type, their legend, the body of their tooltip (shown with
 * reports/kit's useTip), and the empty state.
 */

/**
 * One series, as in Viz's SeriesDef. `color` is always given, so a series keeps its colour wherever it
 * appears and when others are hidden: Google is var(--s1) and Bing var(--s2) everywhere. `icon` is a
 * small logo shown before the name in the legend and the tooltip (BrandIcon at size 14). The name is
 * always written too, so the icon is hidden from screen readers.
 */
export interface EngineSeries {
  key: string;
  label: string;
  color: string;
  icon?: ReactNode;
}

/** Keyboard focus on a mark that isn't a button: the app's outline (MARK adds a pointer, for buttons). */
export const FOCUSABLE = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

export function Icon({ children }: { children?: ReactNode }) {
  return children ? (
    <span aria-hidden className="inline-flex shrink-0 items-center">
      {children}
    </span>
  ) : null;
}

/** One key per series, in order. `extra` adds a figure after a name (a share, a total). */
export function Legend({
  series,
  shape,
  extra,
}: {
  series: readonly EngineSeries[];
  shape: "line" | "square" | "dot";
  extra?: (s: EngineSeries, i: number) => ReactNode;
}) {
  if (series.length < 2) return null;
  return (
    <div data-legend className="flex flex-wrap gap-x-4 gap-y-1">
      {series.map((s, i) => (
        <Key key={s.key} color={s.color} shape={shape}>
          <Icon>{s.icon}</Icon>
          {s.label}
          {extra && <span className="tabular-nums text-ink">{extra(s, i)}</span>}
        </Key>
      ))}
    </div>
  );
}

export interface TipRow {
  /** The series' colour, drawn as a short line before its name. */
  color?: string;
  icon?: ReactNode;
  label: ReactNode;
  value: string;
  /** A second figure, such as the share. */
  sub?: string;
}

/**
 * What a tooltip says, for useTip's `title` (its rows are text only, these have a colour key and an icon).
 * Values lead: they're in ink and medium weight, names in ink2.
 */
export function TipBody({ title, rows = [], note }: { title: ReactNode; rows?: TipRow[]; note?: ReactNode }) {
  return (
    <>
      <span className="flex items-center gap-1.5">{title}</span>
      {rows.length > 0 && (
        <span className="mt-1 flex flex-col gap-0.5 font-normal">
          {rows.map((row, i) => (
            <span key={i} className="flex items-center gap-1.5">
              <span aria-hidden className="h-[3px] w-3 shrink-0 rounded-sm" style={{ backgroundColor: row.color ?? "transparent" }} />
              <Icon>{row.icon}</Icon>
              <span className="text-ink2">{row.label}</span>
              <span className="ml-auto pl-3 font-medium tabular-nums text-ink">{row.value}</span>
              {row.sub !== undefined && <span className="w-11 shrink-0 text-right tabular-nums text-ink2">{row.sub}</span>}
            </span>
          ))}
        </span>
      )}
      {note && <span className="mt-1 block font-normal text-ink2">{note}</span>}
    </>
  );
}

/** Instead of a chart with nothing to draw. */
export function NoData({ chart, label, children = "No data" }: { chart: string; label: string; children?: ReactNode }) {
  return (
    <p data-chart={chart} className="py-6 text-center text-xs text-ink3">
      <span className="sr-only">{label}: </span>
      {children}
    </p>
  );
}
