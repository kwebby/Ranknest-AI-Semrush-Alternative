"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Info, Minus } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import type { EngineSeries } from "@/components/charts/engines";
import { ENGINE_COLOR } from "@/lib/search/engine";

/**
 * The small parts the Bing page and Performance's Bing and Both views share: the two engines as chart
 * series (Google var(--s1), Bing var(--s2), always with the logo and the word), a panel with a heading
 * row, a headline tile, a change with its arrow and word, and the notes that say what Bing's numbers
 * are and aren't.
 */

export const GOOGLE_SERIES: EngineSeries = { key: "google", label: "Google", color: ENGINE_COLOR.google, icon: <BrandIcon name="google" size={14} showTitle={false} /> };
export const BING_SERIES: EngineSeries = { key: "bing", label: "Bing", color: ENGINE_COLOR.bing, icon: <BrandIcon name="bing" size={14} showTitle={false} /> };
export const ENGINE_SERIES: readonly [EngineSeries, EngineSeries] = [GOOGLE_SERIES, BING_SERIES];

export const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** A card with a heading row: title on the left, a note and any controls on the right. */
export function Panel({
  title,
  note,
  extra,
  className = "",
  bodyClassName = "",
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  extra?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={typeof title === "string" ? title : undefined} className={`flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel ${className}`}>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs">
        <h2 className="flex min-w-0 items-center gap-1.5 font-semibold text-ink">{title}</h2>
        {(note || extra) && (
          <div className="flex flex-wrap items-center gap-2">
            {extra}
            {note && <span className="text-[11px] text-ink2">{note}</span>}
          </div>
        )}
      </div>
      <div className={`min-h-0 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

/** A chart's card: a heading, a line under it, then the chart with some air. */
export function ChartCard({ id, title, note, extra, className = "", children }: { id: string; title: ReactNode; note?: ReactNode; extra?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-lg border border-line bg-panel px-4 py-3 text-xs ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h2 id={id} className="flex items-center gap-1.5 font-semibold text-ink">
            {title}
          </h2>
          {note && <p className="text-[11px] text-ink2">{note}</p>}
        </div>
        {extra}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/**
 * A change in words and an arrow, never colour alone. `lowerIsBetter` for a position: the delta from
 * the data layer is already sign-flipped (up means better), so the words say improved or worsened.
 */
export function Delta({ value, lowerIsBetter = false, title }: { value: number | null | undefined; lowerIsBetter?: boolean; title?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="text-[11px] text-ink3">—</span>;
  const flat = Math.abs(value) < 0.05;
  const up = value > 0;
  const word = flat ? "no change" : lowerIsBetter ? (up ? "improved" : "worsened") : up ? "up" : "down";
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular-nums ${flat ? "text-ink2" : up ? "text-acc-ink" : "text-danger"}`}>
      {flat ? <Minus className="h-3 w-3" aria-hidden /> : up ? <ArrowUp className="h-3 w-3" aria-hidden /> : <ArrowDown className="h-3 w-3" aria-hidden />}
      <span className="sr-only">{word} </span>
      {Math.abs(value).toFixed(1)}%
      {title && <span className="sr-only"> ({title})</span>}
    </span>
  );
}

/** One headline number. `under` is what goes below it: a split between the engines, or a hint. */
export function Tile({ label, value, delta, lowerIsBetter, deltaTitle, under, mark }: { label: string; value: ReactNode; delta?: number | null; lowerIsBetter?: boolean; deltaTitle?: string; under?: ReactNode; mark?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-[1_1_150px] flex-col gap-0.5 bg-panel px-3.5 py-2">
      <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4">
        <span className="flex min-w-0 items-center gap-1.5 truncate text-ink2">
          {mark}
          {label}
        </span>
        {delta !== undefined && <Delta value={delta} lowerIsBetter={lowerIsBetter} title={deltaTitle} />}
      </div>
      <div className="text-[20px] leading-[26px] font-semibold text-ink tabular-nums">{value}</div>
      {under && <div className="min-w-0 text-[11px] leading-4 text-ink2">{under}</div>}
    </div>
  );
}

/** A row of tiles with a 1 px line between them. A last row that isn't full stretches to fill it. */
export function Tiles({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={label} className={`flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line ${className}`}>
      {children}
    </section>
  );
}

/** What the numbers are and aren't, said once, briefly. */
export function Notes({ notes, label = "About these numbers" }: { notes: readonly { id: string; text: string }[]; label?: string }) {
  if (!notes.length) return null;
  return (
    <section aria-label={label} className="rounded-lg border border-line bg-panel px-4 py-2.5 text-xs text-ink2">
      <ul className="flex flex-col gap-1">
        {notes.map((n) => (
          <li key={n.id} className="flex items-start gap-2">
            <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink3" />
            <span>{n.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A Google or Bing number in a table cell: the logo, then the number (the logo's name is read out). */
export function EngineNumber({ engine, children }: { engine: "google" | "bing"; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <span aria-hidden className="inline-flex">
        <BrandIcon name={engine} size={12} showTitle={false} />
      </span>
      <span className="sr-only">{engine === "google" ? "Google" : "Bing"} </span>
      {children}
    </span>
  );
}
