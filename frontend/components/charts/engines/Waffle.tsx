"use client";

import { useId, useState, type ReactNode } from "react";
import { formatNumber } from "@/lib/reports/meta";
import { OTHER, PALETTE } from "@/components/charts/Viz";
import { moveBetweenMarks, useTip } from "@/components/reports/kit";
import { largestRemainder, percentText, shareSplit } from "./math";
import { FOCUSABLE, Icon, NoData, TipBody } from "./parts";

/**
 * Each category's share of a whole as squares in a grid (10 × 10: one square is 1%). The squares are
 * shared out by largest remainder, so they always fill the grid exactly. Five categories at most get
 * their own colour; any after the fifth are one "Other", in var(--ref).
 */

export interface WaffleItem {
  label: string;
  value: number;
  /** Unique; the label when left out. */
  key?: string;
  /** var(--s1) to var(--s5) by position when left out. Pass it to keep a category's colour fixed (Google var(--s1), Bing var(--s2)). */
  color?: string;
  icon?: ReactNode;
}

export interface WaffleProps {
  /** In the order to draw them. Items after the fifth are put together as "Other". */
  items: readonly WaffleItem[];
  /** The chart's name for screen readers. */
  label: string;
  /** What the values count ("clicks"). */
  unit?: string;
  format?: (value: number) => string;
  rows?: number;
  cols?: number;
  /** The grid's largest width in px. */
  size?: number;
}

export interface WafflePart {
  key: string;
  label: string;
  value: number;
  color: string;
  icon?: ReactNode;
  /** How many squares it gets. */
  cells: number;
  /** Its share in percent; all of them add up to exactly 100. */
  share: number;
}

/** The categories as drawn: at most five, then "Other", each with its colour, squares and share. */
export function waffleParts(items: readonly WaffleItem[], cells = 100): WafflePart[] {
  const kept = items.length > 5 ? items.slice(0, 5) : items;
  const rest = items.length > 5 ? items.slice(5) : [];
  const parts = [
    ...kept.map((item, i) => ({ key: item.key ?? item.label, label: item.label, value: Math.max(0, item.value || 0), color: item.color ?? PALETTE[i], icon: item.icon })),
    ...(rest.length
      ? [{ key: "\u0000other", label: rest.length === 1 ? rest[0].label : `Other (${rest.length})`, value: rest.reduce((sum, item) => sum + Math.max(0, item.value || 0), 0), color: OTHER, icon: rest.length === 1 ? rest[0].icon : undefined }]
      : []),
  ];
  const squares = largestRemainder(parts.map((p) => p.value), cells);
  const shares = shareSplit(parts.map((p) => p.value));
  return parts.map((p, i) => ({ ...p, cells: squares[i], share: shares[i] }));
}

export function Waffle({ items, label, unit, format = formatNumber, rows = 10, cols = 10, size = 200 }: WaffleProps) {
  const tip = useTip();
  const [over, setOver] = useState<string | null>(null);
  const summaryId = useId();
  const n = Math.max(1, Math.round(rows) * Math.round(cols));
  const parts = waffleParts(items, n);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (!total) return <NoData chart="waffle" label={label} />;

  const units = unit ? ` ${unit}` : "";
  const squares = parts.flatMap((p) => Array.from({ length: p.cells }, () => p));
  const each = percentText(100 / n, 2);
  const info = (p: WafflePart) => ({
    title: (
      <TipBody
        title={
          <>
            <Icon>{p.icon}</Icon>
            {p.label}
          </>
        }
        rows={[
          { color: p.color, label: unit ? capitalised(unit) : "Value", value: format(p.value) },
          { label: "Share", value: percentText(p.share) },
          { label: "Squares", value: `${p.cells} of ${n}` },
        ]}
      />
    ),
  });
  const summary = `${label}: ${parts.map((p) => `${p.label} ${format(p.value)}${units} (${percentText(p.share)})`).join(", ")}. Total ${format(total)}${units}. Each square is ${each}.`;

  return (
    <div data-chart="waffle" className="flex min-w-0 flex-wrap items-start gap-x-5 gap-y-3">
      <div ref={tip.box} className="relative w-full shrink-0" style={{ maxWidth: size }}>
        <div
          role="img"
          aria-label={label}
          aria-describedby={summaryId}
          className="grid gap-[2px]"
          style={{ gridTemplateColumns: `repeat(${Math.round(cols)}, minmax(0, 1fr))` }}
          onPointerLeave={() => {
            setOver(null);
            tip.hide();
          }}
        >
          {squares.map((p, i) => (
            <span
              key={i}
              data-cell={p.key}
              className="aspect-square rounded-[2px]"
              style={{ backgroundColor: p.color, opacity: over && over !== p.key ? 0.3 : 1 }}
              onPointerEnter={(e) => {
                setOver(p.key);
                const r = e.currentTarget.getBoundingClientRect();
                tip.showAt(r.left + r.width / 2, r.top, r.bottom, info(p));
              }}
            />
          ))}
        </div>
        {tip.card}
      </div>
      <ul aria-label={`${label}, by category`} onKeyDown={moveBetweenMarks} className="min-w-0 flex-[1_1_180px] text-xs">
        {parts.map((p, i) => (
          <li
            key={p.key}
            data-mark=""
            tabIndex={i === 0 ? 0 : -1}
            onPointerEnter={() => setOver(p.key)}
            onPointerLeave={() => setOver(null)}
            onFocus={() => setOver(p.key)}
            onBlur={() => setOver(null)}
            className={`${FOCUSABLE} flex min-h-7 items-center gap-2 rounded px-1.5 ${over === p.key ? "bg-raise" : ""}`}
          >
            <span aria-hidden className="size-[9px] shrink-0 rounded-sm" style={{ backgroundColor: p.color }} />
            <Icon>{p.icon}</Icon>
            <span className="min-w-0 flex-1 truncate text-ink" title={p.label}>
              {p.label}
            </span>
            <span className="shrink-0 font-medium tabular-nums text-ink">
              {format(p.value)}
              <span className="sr-only">{units},</span>
            </span>
            <span className="w-12 shrink-0 text-right tabular-nums text-ink2">{percentText(p.share)}</span>
          </li>
        ))}
      </ul>
      <p id={summaryId} className="sr-only">
        {summary}
      </p>
    </div>
  );
}

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
