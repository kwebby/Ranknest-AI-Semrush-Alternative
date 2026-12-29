"use client";

import { useId, type CSSProperties, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { formatNumber } from "@/lib/reports/meta";
import { MARK, moveBetweenMarks, useTip } from "@/components/reports/kit";
import { dumbbellCounts, gapWords, scaleFor, sortDumbbell, trimmed, valueAt, type DumbbellSort } from "./math";
import { FOCUSABLE, Icon, Legend, NoData, TipBody, type EngineSeries } from "./parts";

/**
 * One row per item with two values, A and B, joined by a line: the same query's position on Google and
 * on Bing, say. Each dot has its value beside it, and the row says the gap in words. A row with only one
 * value has one dot and says why. Rows are a fixed height, so 5 or 200 of them scroll evenly.
 */

export interface DumbbellRow {
  label: string;
  /** Unique; the label when left out. */
  id?: string;
  /** A small icon before the label (SiteIcon for a page). */
  icon?: ReactNode;
}

export interface DumbbellProps<T extends DumbbellRow> {
  /** A's value is row[series[0].key], B's is row[series[1].key]. A missing value is null or left out. */
  rows: readonly T[];
  series: readonly [EngineSeries, EngineSeries];
  /** The chart's name for screen readers. */
  label: string;
  /** Positions: the axis runs from 1 on the left, and the lower value wins. */
  lowerIsBetter?: boolean;
  /** "gap" (the default) puts the biggest differences first. */
  sort?: DumbbellSort;
  /** The axis' ends. By default 1 (or 0) up to a round number past the largest value. */
  domain?: readonly [number, number];
  format?: (value: number) => string;
  /** The gap's unit, singular and plural: ["place", "places"] by default with lowerIsBetter. */
  unit?: readonly [string, string];
  /** Words for a missing value, given that side's name: (name) => `not in ${name}'s top queries`. */
  missing?: (name: string) => string;
  /** The label column's heading, e.g. "Query". */
  labelHeader?: string;
  rowHeight?: number;
  /** Scroll inside the chart past this height. Without it the page scrolls; the axis stays in view either way. */
  maxHeight?: number | string;
  picked?: string | null;
  onPick?: (row: T) => void;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const SORTED: Record<DumbbellSort, (a: string, b: string) => string> = {
  gap: () => "biggest gap first",
  a: (a) => `by ${a}, best first`,
  b: (_, b) => `by ${b}, best first`,
  none: () => "as given",
};

function Dot({ at, color }: { at: number; color: string }) {
  return <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel" style={{ left: `${at}%`, backgroundColor: color }} />;
}

/** A value beside its dot: to the left of the left dot, to the right of the right one. */
function Value({ at, side, strong, children }: { at: number; side: "left" | "right"; strong?: boolean; children: ReactNode }) {
  const place: CSSProperties = side === "left" ? { right: `calc(${100 - at}% + 9px)` } : { left: `calc(${at}% + 9px)` };
  return (
    <span className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[11px] tabular-nums ${strong ? "font-medium text-ink" : "text-ink2"}`} style={place}>
      {children}
    </span>
  );
}

export function Dumbbell<T extends DumbbellRow>({
  rows,
  series,
  label,
  lowerIsBetter = false,
  sort = "gap",
  domain,
  format = lowerIsBetter ? (v: number) => trimmed(v) : formatNumber,
  unit,
  missing,
  labelHeader = "",
  rowHeight = 28,
  maxHeight,
  picked = null,
  onPick,
}: DumbbellProps<T>) {
  const tip = useTip();
  const summaryId = useId();
  if (!rows.length) return <NoData chart="dumbbell" label={label} />;

  const [A, B] = series;
  const sorted = sortDumbbell(rows, sort, A.key, B.key, lowerIsBetter);
  const values = rows.flatMap((row) => [valueAt(row, A.key), valueAt(row, B.key)]).filter((v): v is number => v !== null);
  const from = domain?.[0] ?? (Math.min(0, ...values) < 0 ? Math.min(...values) : lowerIsBetter ? 1 : 0);
  const scale = domain ? { lo: domain[0], hi: domain[1], ticks: scaleFor([domain[1]], domain[0]).ticks.filter((t) => t <= domain[1]) } : scaleFor([...values, lowerIsBetter ? 10 : 0], from);
  const pos = (v: number) => 100 * Math.max(0, Math.min(1, (v - scale.lo) / (scale.hi - scale.lo || 1)));
  // Room either side of the line for the values written beside the end dots.
  const pad = Math.round(Math.min(64, Math.max(28, 10 + 6.5 * Math.max(0, ...values.map((v) => format(v).length)))));
  const cols = `minmax(0, min(160px, 38%)) minmax(0, 1fr)`;
  const words = (a: number | null, b: number | null) => gapWords(a, b, { a: A.label, b: B.label, lowerIsBetter, format, unit, missing });
  const idOf = (row: T) => row.id ?? row.label;
  const active = Math.max(0, sorted.findIndex((row) => idOf(row) === picked));

  const counts = dumbbellCounts(rows, A.key, B.key, lowerIsBetter);
  const wins = lowerIsBetter ? "better" : "higher";
  const summary =
    `${rows.length} ${rows.length === 1 ? "row" : "rows"}, ${A.label} against ${B.label}${lowerIsBetter ? ", where lower is better" : ""}. ` +
    `${A.label} ${wins} on ${counts.a}, ${B.label} ${wins} on ${counts.b}, the same on ${counts.level}.` +
    (counts.onlyA ? ` Only ${A.label} has ${counts.onlyA}.` : "") +
    (counts.onlyB ? ` Only ${B.label} has ${counts.onlyB}.` : "") +
    (counts.neither ? ` ${counts.neither} have neither.` : "") +
    ` Sorted ${SORTED[sort](A.label, B.label)}.`;

  const plot = (a: number | null, b: number | null, gap: string) => {
    if (a === null && b === null) return <span className="absolute inset-y-0 left-0 flex items-center whitespace-nowrap text-[11px] text-ink3">{gap}</span>;
    if (a === null || b === null) {
      const v = (a ?? b)!;
      const at = pos(v);
      const right = at <= 55;
      const place: CSSProperties = right ? { left: `calc(${at}% + 9px)`, maxWidth: `calc(${100 - at}% + ${pad - 9}px)` } : { right: `calc(${100 - at}% + 9px)`, maxWidth: `calc(${at}% + ${pad - 9}px)` };
      return (
        <>
          <Dot at={at} color={(a === null ? B : A).color} />
          <span className={`absolute top-1/2 flex -translate-y-1/2 gap-1 whitespace-nowrap text-[11px] ${right ? "" : "flex-row-reverse"}`} style={place}>
            <span className="shrink-0 tabular-nums text-ink2">{format(v)}</span>
            <span className="shrink-0 text-ink3">·</span>
            <span className="truncate text-ink3" title={capital(gap)}>
              {gap}
            </span>
          </span>
        </>
      );
    }
    const pa = pos(a);
    const pb = pos(b);
    const aLeft = pa <= pb;
    const winner = a === b ? null : (lowerIsBetter ? a < b : a > b) ? "a" : "b";
    return (
      <>
        <span className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-ink3/40" style={{ left: `${Math.min(pa, pb)}%`, width: `${Math.abs(pa - pb)}%` }} />
        {pa === pb ? (
          <span className="absolute top-1/2 flex size-3 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-full border-2 border-panel" style={{ left: `${pa}%` }}>
            <span className="h-full w-1/2" style={{ backgroundColor: A.color }} />
            <span className="h-full w-1/2" style={{ backgroundColor: B.color }} />
          </span>
        ) : (
          <>
            <Dot at={pa} color={A.color} />
            <Dot at={pb} color={B.color} />
          </>
        )}
        <Value at={aLeft ? pa : pb} side="left" strong={winner === (aLeft ? "a" : "b")}>
          {format(aLeft ? a : b)}
        </Value>
        <Value at={aLeft ? pb : pa} side="right" strong={winner === (aLeft ? "b" : "a")}>
          {format(aLeft ? b : a)}
        </Value>
      </>
    );
  };

  return (
    <div ref={tip.box} data-chart="dumbbell" className="relative min-w-0">
      <div className="mb-2">
        <Legend series={series} shape="dot" />
      </div>
      <div className={maxHeight !== undefined ? "overflow-y-auto" : ""} style={maxHeight !== undefined ? { maxHeight } : undefined}>
        <div aria-hidden className="sticky top-0 z-[1] grid border-b border-line bg-panel text-[11px] leading-4" style={{ gridTemplateColumns: cols }}>
          <span className="self-end truncate px-2 pb-1 text-ink2">{labelHeader}</span>
          <span className={`relative ${lowerIsBetter ? "h-9" : "h-6"}`}>
            {lowerIsBetter && (
              <span className="absolute inset-x-0 top-0.5 flex justify-between text-ink3" style={{ paddingLeft: pad, paddingRight: pad }}>
                <span className="-translate-x-1/2">← Better</span>
                <span className="translate-x-1/2">Worse →</span>
              </span>
            )}
            <span className="absolute bottom-1 h-4" style={{ left: pad, right: pad }}>
              {scale.ticks.map((t) => (
                <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums text-ink3" style={{ left: `${pos(t)}%` }}>
                  {format(t)}
                </span>
              ))}
            </span>
          </span>
        </div>
        <div className="relative">
          <div aria-hidden className="pointer-events-none absolute inset-0 grid" style={{ gridTemplateColumns: cols }}>
            <span />
            <span className="relative">
              <span className="absolute inset-y-0" style={{ left: pad, right: pad }}>
                {scale.ticks.map((t) => (
                  <span key={t} className="absolute inset-y-0 w-px bg-line" style={{ left: `${pos(t)}%` }} />
                ))}
              </span>
            </span>
          </div>
          <ul role="list" aria-label={label} aria-describedby={summaryId} onKeyDown={moveBetweenMarks} className="relative">
            {sorted.map((row, i) => {
              const id = idOf(row);
              const a = valueAt(row, A.key);
              const b = valueAt(row, B.key);
              const gap = words(a, b);
              const said = [a !== null ? `${A.label} ${format(a)}` : "", b !== null ? `${B.label} ${format(b)}` : ""].filter(Boolean).join(", ");
              const present = [a, b].filter((v): v is number => v !== null).map(pos);
              const mid = present.length ? (Math.min(...present) + Math.max(...present)) / 2 : 0;
              const info = {
                title: (
                  <TipBody
                    title={
                      <>
                        <Icon>{row.icon}</Icon>
                        {row.label}
                      </>
                    }
                    rows={[
                      { color: A.color, icon: A.icon, label: A.label, value: a === null ? "—" : format(a) },
                      { color: B.color, icon: B.icon, label: B.label, value: b === null ? "—" : format(b) },
                    ]}
                    note={capital(gap)}
                  />
                ),
              };
              const place = (e: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
                const rowBox = e.currentTarget.getBoundingClientRect();
                const plotBox = e.currentTarget.querySelector("[data-plot]")?.getBoundingClientRect() ?? rowBox;
                tip.showAt(plotBox.left + pad + (mid / 100) * Math.max(0, plotBox.width - 2 * pad), rowBox.top, rowBox.bottom, info);
              };
              const mark = {
                "data-mark": "",
                tabIndex: i === active ? 0 : -1,
                onPointerEnter: place,
                onPointerLeave: tip.hide,
                onFocus: place,
                onBlur: tip.hide,
                style: { gridTemplateColumns: cols, height: rowHeight },
              };
              const body = (
                <>
                  <span className="sr-only">{`${row.label}: ${said ? `${said}. ` : ""}${capital(gap)}.`}</span>
                  <span aria-hidden className="flex min-w-0 items-center gap-1.5 px-2 text-ink">
                    <Icon>{row.icon}</Icon>
                    <span className="truncate" title={row.label}>
                      {row.label}
                    </span>
                  </span>
                  <span aria-hidden data-plot className="relative h-full">
                    <span className="absolute inset-y-0" style={{ left: pad, right: pad }}>
                      {plot(a, b, gap)}
                    </span>
                  </span>
                </>
              );
              const on = id === picked;
              return onPick ? (
                <li key={id}>
                  <button type="button" aria-pressed={on} onClick={() => onPick(row)} className={`${MARK} grid w-full items-center rounded-[5px] text-left text-xs ${on ? "bg-tint" : "hover:bg-raise"}`} {...mark}>
                    {body}
                  </button>
                </li>
              ) : (
                <li key={id} className={`${FOCUSABLE} grid items-center rounded-[5px] text-xs hover:bg-raise`} {...mark}>
                  {body}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <p id={summaryId} className="sr-only">
        {summary}
      </p>
      {tip.card}
    </div>
  );
}
