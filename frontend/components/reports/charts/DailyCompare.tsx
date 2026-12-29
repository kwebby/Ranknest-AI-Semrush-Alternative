"use client";

import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { DailyPoint } from "@/lib/gsc/types";
import { Key, MARK, niceStep, useWidth } from "../kit";

/**
 * Daily clicks and daily impressions side by side, each on its own scale, with the previous period
 * dashed behind. Pointing at either shows that day in both. Clicking picks the day, and so do the
 * arrow keys, so the table and the inspector can follow along.
 */

const H = 104;

export function DailyCompare({
  daily,
  previous,
  picked,
  onPick,
}: {
  daily: DailyPoint[];
  previous: DailyPoint[];
  picked: string | null;
  onPick: (date: string) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (daily.length < 2) return <p className="py-6 text-center text-xs text-ink2">Not enough days to draw a chart.</p>;
  const chosen = daily.findIndex((point) => point.date === picked);
  const at = hover !== null && hover < daily.length ? hover : chosen;
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap justify-end gap-x-4">
        <Key color="var(--s1)">This period</Key>
        {previous.length > 1 && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-ink2">
            <svg aria-hidden width={14} height={3}>
              <path d="M0 1.5H14" stroke="var(--ref)" strokeWidth={2} strokeDasharray="4 3" />
            </svg>
            Previous period
          </span>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-5 gap-y-3">
        {(["clicks", "impressions"] as const).map((measure) => (
          <Lines key={measure} measure={measure} daily={daily} previous={previous} at={at} chosen={chosen} hovering={hover !== null} onHover={setHover} onPick={onPick} />
        ))}
      </div>
    </div>
  );
}

function Lines({
  measure,
  daily,
  previous,
  at,
  chosen,
  hovering,
  onHover,
  onPick,
}: {
  measure: "clicks" | "impressions";
  daily: DailyPoint[];
  previous: DailyPoint[];
  /** The day being shown: the one pointed at, or the one picked. -1 for none. */
  at: number;
  chosen: number;
  hovering: boolean;
  onHover: (i: number | null) => void;
  onPick: (date: string) => void;
}) {
  const [ref, width] = useWidth();
  const [focused, setFocused] = useState(false);
  const name = measure === "clicks" ? "Clicks" : "Impressions";
  const n = daily.length;
  // Both periods are the same length, so day 1 lines up with day 1.
  const before = previous.slice(0, n);
  const step = niceStep(Math.max(1, ...daily.map((p) => p[measure]), ...before.map((p) => p[measure])), 2);
  const x = (i: number) => (width * i) / (n - 1);
  const y = (v: number) => H - (H * v) / (2 * step);
  const line = (points: DailyPoint[]) => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[measure]).toFixed(1)}`).join("");
  const sum = (points: DailyPoint[]) => points.reduce((s, p) => s + p[measure], 0);

  const nearest = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / Math.max(1, r.width)) * (n - 1))));
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const from = chosen < 0 ? n - 1 : chosen;
    const to =
      e.key === "ArrowLeft" || e.key === "ArrowDown" ? from - 1
      : e.key === "ArrowRight" || e.key === "ArrowUp" ? from + 1
      : e.key === "PageDown" ? from - 7
      : e.key === "PageUp" ? from + 7
      : e.key === "Home" ? 0
      : e.key === "End" ? n - 1
      : null;
    if (to === null) return;
    e.preventDefault();
    onHover(null);
    onPick(daily[Math.max(0, Math.min(n - 1, to))].date);
  };

  const point = at >= 0 ? daily[at] : null;
  const past = at >= 0 ? before[at] : undefined;
  const spot = chosen < 0 ? n - 1 : chosen;
  const ticks = [0, Math.floor((n - 1) / 2), n - 1];

  return (
    <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-x-2 text-[11px] text-ink3">
      <span />
      <span className="pb-1 font-medium text-ink2">{name}</span>
      <div aria-hidden className="relative" style={{ height: H }}>
        {[2, 1, 0].map((t) => (
          <span key={t} className="absolute right-0 -translate-y-1/2 tabular-nums" style={{ top: y(t * step) }}>
            {compactNumber(t * step)}
          </span>
        ))}
      </div>
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label={`Daily ${name.toLowerCase()}, ${formatNumber(sum(daily))} in total${before.length > 1 ? `, ${formatNumber(sum(before))} in the previous period` : ""}. Use the arrow keys to pick a day.`}
        aria-valuemin={1}
        aria-valuemax={n}
        aria-valuenow={spot + 1}
        aria-valuetext={`${daily[spot].date}, ${formatNumber(daily[spot][measure])} ${name.toLowerCase()}`}
        onPointerMove={(e) => onHover(nearest(e))}
        onPointerLeave={() => onHover(null)}
        onClick={(e) => onPick(daily[nearest(e as unknown as PointerEvent<HTMLElement>)].date)}
        onKeyDown={onKey}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={`${MARK} relative rounded-sm`}
        style={{ height: H, cursor: "crosshair" }}
      >
        {width > 0 && (
          <svg aria-hidden width={width} height={H} className="absolute inset-0 overflow-visible">
            {[0, 1, 2].map((t) => (
              <path key={t} d={`M0 ${y(t * step)}H${width}`} stroke={t ? "var(--line)" : "var(--line2)"} />
            ))}
            {before.length > 1 && <path d={line(before)} fill="none" stroke="var(--ref)" strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" />}
            <path d={line(daily)} fill="none" stroke="var(--s1)" strokeWidth={2} strokeLinejoin="round" />
            {point && (
              <>
                <path d={`M${x(at)} 0V${H}`} stroke="var(--ink3)" />
                <circle cx={x(at)} cy={y(point[measure])} r={4} fill="var(--s1)" stroke="var(--panel)" strokeWidth={2} />
              </>
            )}
          </svg>
        )}
        {/* Only while it's being used: left open, it would cover the lines beside the picked day. */}
        {point && (hovering || focused) && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-1 z-20 whitespace-nowrap rounded-md border border-line2 bg-panel px-2 py-1 text-xs text-ink"
            style={x(at) > width / 2 ? { right: width - x(at) + 8 } : { left: x(at) + 8 }}
          >
            <div className="text-[11px] text-ink2">{point.date}</div>
            <div className="font-medium tabular-nums">
              {formatNumber(point[measure])} {name.toLowerCase()}
            </div>
            {past && (
              <div className="text-[11px] tabular-nums text-ink2">
                {formatNumber(past[measure])} on {past.date}
              </div>
            )}
          </div>
        )}
      </div>
      <span />
      <div aria-hidden className="relative mt-1 h-4">
        {ticks.map((i, k) => (
          <span key={i} className={`absolute whitespace-nowrap ${k === 0 ? "left-0" : k === 2 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
            {n > 90 ? daily[i].date : daily[i].date.slice(5)}
          </span>
        ))}
      </div>
    </div>
  );
}
