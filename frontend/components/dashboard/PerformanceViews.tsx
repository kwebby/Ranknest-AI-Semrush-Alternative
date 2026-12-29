"use client";

import { useCallback, useState } from "react";
import type { DailyPoint, TopQuery } from "@/lib/gsc/types";
import { WEEKDAYS, calendarDays, dayName, opportunityMap, placeLabels, type LabelSide, type Picked } from "./performance";

/**
 * Search performance's two extra views. Both use the numbers the page already has, and the page
 * keeps the matching table under each. Picking something here picks the same row there.
 */

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc";
const whole = (n: number) => Math.round(n).toLocaleString("en-US");

/** The map's height, and the margin that keeps every bubble inside it. Its scales start at the margin. */
const MAP_H = 300;
const INSET = 24;

const LABEL: Record<LabelSide, string> = {
  right: "left-full top-1/2 ml-[5px] -translate-y-1/2",
  left: "right-full top-1/2 mr-[5px] -translate-y-1/2",
  above: "bottom-full left-1/2 mb-[5px] -translate-x-1/2",
  below: "top-full left-1/2 mt-[5px] -translate-x-1/2",
};

export function OpportunityMap({ queries, picked, onPick }: { queries: TopQuery[]; picked: Picked | null; onPick: (picked: Picked) => void }) {
  const { bubbles, lastPosition, top } = opportunityMap(queries);
  const [width, setWidth] = useState(0);
  // React runs the cleanup this returns when the map goes.
  const box = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const sizes = new ResizeObserver(() => setWidth(el.clientWidth));
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  const sides = width ? placeLabels(bubbles, width, MAP_H, INSET) : [];
  const at = (position: number) => ((position - 1) / (lastPosition - 1)) * 100;

  return (
    <section aria-labelledby="opportunities" className="rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="opportunities" className="font-semibold text-ink">
          High and to the right: many people see it, few reach it
        </h2>
        <span className="text-[11px] text-ink2">Bubble size shows clicks. Your top queries, last 28 days.</span>
      </div>
      <div className="overflow-x-auto p-px">
        <div className="grid min-w-[560px] grid-cols-[56px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[11px] leading-4 text-ink3">
          {/* Half a line up from the margin, so each number sits level with its line. */}
          <div aria-hidden className="flex flex-col justify-between text-right tabular-nums" style={{ height: MAP_H, paddingBlock: INSET - 8 }}>
            {[1, 0.5, 0].map((part) => (
              <span key={part}>{whole(top * part)}</span>
            ))}
          </div>
          <div ref={box} className="relative rounded-md border border-line bg-sunk" style={{ height: MAP_H }}>
            <div className="absolute" style={{ inset: INSET }}>
              <div aria-hidden className="absolute bg-tint opacity-60" style={{ top: -INSET, bottom: -INSET, left: `${at(4)}%`, width: `${at(10) - at(4)}%` }} />
              {[0, 50, 100].map((y) => (
                <div key={y} aria-hidden className="absolute inset-x-0 border-t border-line" style={{ top: `${y}%` }} />
              ))}
              <span className="absolute whitespace-nowrap text-acc-ink" style={{ top: -INSET + 4, left: `calc(${at(4)}% + 8px)` }}>
                Positions 4 to 10: within reach
              </span>
              {bubbles.map(({ query, x, y, size }, i) => {
                const on = picked?.kind === "query" && picked.key === query.query;
                const name = `${query.query}: position ${query.position.toFixed(1)}, ${whole(query.impressions)} impressions, ${whole(query.clicks)} clicks`;
                const side = sides[i];
                return (
                  <button
                    key={query.query}
                    type="button"
                    aria-pressed={on}
                    aria-label={name}
                    title={name}
                    onClick={() => onPick({ kind: "query", key: query.query })}
                    className={`group/bubble absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full hover:z-20 focus-visible:z-20 ${on ? "z-10" : ""} ${FOCUS}`}
                    style={{ left: `${x}%`, top: `${y}%`, width: size, height: size }}
                  >
                    <span aria-hidden className={`block h-full w-full rounded-full border-2 ${on ? "border-ink bg-acc" : "border-panel bg-s1"}`} />
                    <span
                      aria-hidden
                      className={`pointer-events-none absolute whitespace-nowrap text-ink ${on ? "font-semibold" : ""} ${
                        side ? LABEL[side] : `${x > 60 ? LABEL.left : LABEL.right} rounded-sm bg-panel px-1 opacity-0 group-hover/bubble:opacity-100 group-focus-visible/bubble:opacity-100`
                      }`}
                    >
                      {query.query}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <span />
          <div aria-hidden className="relative h-4" style={{ marginInline: INSET }}>
            {[1, 4, 10, lastPosition].map((p) => (
              <span key={p} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${at(p)}%` }}>
                {p === 1 ? "Position 1" : p}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const SHADES = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];

export function ClicksCalendar({ daily, picked, onPick }: { daily: DailyPoint[]; picked: Picked | null; onPick: (picked: Picked) => void }) {
  if (!daily.length) return null;
  const days = calendarDays(daily);
  return (
    <section aria-labelledby="clicks-calendar" className="rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="clicks-calendar" className="font-semibold text-ink">
          Clicks per day, {dayName(daily[0].date)} to {dayName(daily[daily.length - 1].date)}
        </h2>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-ink2">
          Fewer
          {SHADES.map((shade) => (
            <span key={shade} aria-hidden className="h-3 w-[18px] rounded-sm border border-line" style={{ background: shade }} />
          ))}
          More
        </span>
      </div>
      <div className="overflow-x-auto p-px">
        <div className="grid min-w-[560px] grid-cols-7 gap-1.5">
          {WEEKDAYS.map((name) => (
            <span key={name} aria-hidden className="text-[11px] text-ink3">
              {name}
            </span>
          ))}
          {days.map(({ day, column, level }, i) => {
            const on = picked?.kind === "day" && picked.key === day.date;
            return (
              <button
                key={day.date}
                type="button"
                aria-pressed={on}
                aria-label={`${dayName(day.date, true)}: ${whole(day.clicks)} clicks`}
                title={`${whole(day.clicks)} clicks, ${whole(day.impressions)} impressions`}
                onClick={() => onPick({ kind: "day", key: day.date })}
                className={`flex min-h-[62px] cursor-pointer flex-col justify-between rounded-md border-2 px-2.5 py-1.5 text-left ${on ? "border-ink" : "border-transparent"} ${level > 2 ? "text-on-acc" : "text-ink"} ${FOCUS}`}
                style={{ background: SHADES[level], gridColumnStart: i === 0 ? column + 1 : undefined }}
              >
                <span className="text-[11px]">{dayName(day.date)}</span>
                <span className="text-base font-semibold tabular-nums">{whole(day.clicks)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
