"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

/**
 * A check's totals, as the shared Kpi tiles look. In a short window (760 px tall or less) each tile becomes
 * one line, number then words, its note moved into the tooltip, so the chart and table stay in view.
 * The classes are written out in full: Tailwind finds them only that way.
 */
/** A change since the step before, as an arrow and words ("3 fewer"), coloured good or bad but never by colour alone. */
export interface TileChange {
  dir: "up" | "down";
  text: string;
  good: boolean;
}

export function Tiles({ label, items }: { label: string; items: { label: string; value: ReactNode; note?: string; change?: TileChange | null }[] }) {
  return (
    <section aria-label={label} className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-px overflow-hidden rounded-lg border border-line bg-line text-xs">
      {items.map((t) => (
        <div
          key={t.label}
          title={t.note || t.change ? `${t.label}${t.change ? `: ${t.change.text}` : ""}${t.note ? `. ${t.note}` : ""}` : undefined}
          className="flex min-w-0 flex-col gap-0.5 bg-panel px-3.5 py-2 [@media(max-height:760px)]:flex-row [@media(max-height:760px)]:items-baseline [@media(max-height:760px)]:gap-2 [@media(max-height:760px)]:py-1.5"
        >
          <span className="truncate text-[11px] leading-4 text-ink2 [@media(max-height:760px)]:order-2 [@media(max-height:760px)]:line-clamp-2 [@media(max-height:760px)]:whitespace-normal">{t.label}</span>
          <span className="flex min-w-0 items-baseline gap-1.5 [@media(max-height:760px)]:max-w-[62%] [@media(max-height:760px)]:shrink-0">
            <b className="max-w-full shrink-0 truncate text-xl leading-6 font-semibold text-ink tabular-nums [@media(max-height:760px)]:text-[15px] [@media(max-height:760px)]:leading-5">{t.value}</b>
            {t.change && (
              <span className={`inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular-nums ${t.change.good ? "text-ok" : "text-bad"}`}>
                {t.change.dir === "up" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />}
                {/* In a short window the arrow alone (the words stay for screen readers and in the tooltip). */}
                <span className="[@media(max-height:760px)]:sr-only">{t.change.text}</span>
              </span>
            )}
            {/* The note sits on the number's line (one line, cut short; the whole of it is the tooltip): ~64 px a tile. */}
            {t.note && <span className="min-w-0 truncate text-[11px] leading-4 text-ink2 [@media(max-height:760px)]:hidden">{t.note}</span>}
          </span>
        </div>
      ))}
    </section>
  );
}

/** A check's short name for the check picker: "Dec 5, 8:07 PM · 3 competitors". The full one is its tooltip. */
export const checkWhen = (iso: string): string => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
