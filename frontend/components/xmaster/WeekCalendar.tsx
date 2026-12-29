"use client";

/**
 * A week planner with real time slots.
 *
 * The hour rail is the point: what to post is inseparable from when, so drafts sit at an hour
 * and the corpus's own posting-hour curve is drawn behind them. Hours the corpus found strong
 * are tinted, which turns "when should I post" from a guess into something the grid answers.
 *
 * This is a PLANNER. X has no scheduling API and a local app cannot post while the laptop is
 * shut, so a slot records an intention and nothing fires on its own.
 *
 * A slot shows its details in the panel. A double-click on an empty one opens the composer for
 * that time. Tab goes to one slot, and the arrow keys move between them.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { XDraft } from "@/lib/x/types";
import { bestHours, clock, dayId, openingHour, signed, slotOf, weekOf, type LocalHour } from "./logic";
import { Button, IconButton } from "./ui";

const DAY_MS = 86_400_000;
const HOUR_PX = 36;
const COLUMNS = "grid grid-cols-[104px_repeat(7,minmax(0,1fr))]";

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export function WeekCalendar({
  week,
  drafts,
  hours,
  ready,
  picked,
  onWeekChange,
  onSlot,
  onDay,
  onPlan,
}: {
  week: Date;
  drafts: XDraft[];
  /** The study's hours, on the user's own clock. */
  hours: readonly LocalHour[];
  /** The drafts have loaded, so it can open on the first planned one. */
  ready: boolean;
  /** The day, or the empty slot, in the details panel. */
  picked: { day: string; hour?: number } | null;
  onWeekChange: (d: Date) => void;
  onSlot: (day: string, hour: number) => void;
  onDay: (day: string) => void;
  /** Open the composer for a time. */
  onPlan: (when: Date) => void;
}) {
  const days = useMemo(() => weekOf(week), [week]);
  const today = new Date();
  const scroller = useRef<HTMLDivElement>(null);
  const start = openingHour(drafts, days);
  // The one slot Tab goes to.
  const [at, setAt] = useState<[row: number, col: number] | null>(null);
  const todayCol = days.findIndex((d) => sameDay(d, today));
  const [row, col] = at ?? [start, Math.max(0, todayCol)];

  const lift = useMemo(() => new Map(hours.map((h) => [h.hour, h.lift])), [hours]);
  const strong = useMemo(() => new Set(bestHours(hours).map((h) => h.hour)), [hours]);

  // Open on what's planned (or the working day) rather than at midnight, and again for another
  // week. Not when a draft changes: that must not move what the user is looking at.
  const opening = useRef(start);
  useEffect(() => {
    opening.current = start;
  });
  const first = dayId(days[0]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = opening.current * HOUR_PX;
  }, [first, ready]);

  const byCell = useMemo(() => {
    const m = new Map<string, XDraft[]>();
    for (const d of drafts) {
      const when = slotOf(d);
      if (!when) continue;
      const t = new Date(when);
      const key = `${dayId(t)}|${t.getHours()}`;
      const list = m.get(key);
      if (list) list.push(d);
      else m.set(key, [d]);
    }
    return m;
  }, [drafts]);

  const label = `${days[0].toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${days[6].toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    const next: [number, number] | null = step
      ? [Math.min(23, Math.max(0, row + step[0])), Math.min(6, Math.max(0, col + step[1]))]
      : e.key === "Home" ? [row, 0] : e.key === "End" ? [row, 6] : null;
    if (!next || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    setAt(next);
    scroller.current?.querySelector<HTMLElement>(`[data-slot="${next[0]}-${next[1]}"]`)?.focus();
  };

  return (
    <section aria-label="Week planner" className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 border-b border-line px-4 py-2">
        <div className="min-w-0 flex-[1_1_260px]">
          <h2 className="font-semibold">{label}</h2>
          <p className="text-[11px] leading-4 text-ink2">
            {strong.size > 0
              ? "Tinted hours performed best in the corpus, converted to your timezone."
              : "Click an hour to plan a post."}
          </p>
        </div>
        <div aria-hidden className="flex gap-3 text-[11px] text-ink2">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[11px] w-4 rounded-[3px] border border-dashed border-ink3" /> Planned
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[11px] w-4 rounded-[3px] border border-ink3 bg-raise" /> Published
          </span>
        </div>
        <div className="flex items-center gap-1">
          <IconButton label="Previous week" onClick={() => onWeekChange(new Date(week.getTime() - 7 * DAY_MS))}>
            <ChevronLeft aria-hidden />
          </IconButton>
          <Button size="sm" onClick={() => onWeekChange(new Date())}>This week</Button>
          <IconButton label="Next week" onClick={() => onWeekChange(new Date(week.getTime() + 7 * DAY_MS))}>
            <ChevronRight aria-hidden />
          </IconButton>
        </div>
      </div>

      <div ref={scroller} className="overflow-auto" style={{ height: "clamp(260px, calc(var(--page-h) * 0.5), 468px)" }}>
        <div role="grid" aria-label={`Hours of the week, ${label}`} onKeyDown={onKeyDown} className="min-w-[680px]">
          <div role="row" className={`${COLUMNS} sticky top-0 z-10 border-b border-line bg-panel`}>
            <span role="columnheader">
              <span className="sr-only">Hour</span>
            </span>
            {days.map((d) => (
              <div key={dayId(d)} role="columnheader" className="flex flex-wrap gap-x-1.5 border-l border-line px-2 py-1.5 tabular-nums">
                <span className={sameDay(d, today) ? "font-semibold text-acc-ink" : "font-medium"}>
                  {d.toLocaleDateString(undefined, { weekday: "short" })} {d.getDate()}
                </span>
                <span className="text-[11px] text-ink3">{sameDay(d, today) ? "Today" : d.toLocaleDateString(undefined, { month: "short" })}</span>
              </div>
            ))}
          </div>

          {Array.from({ length: 24 }, (_, hour) => {
            const best = strong.has(hour);
            const change = lift.get(hour);
            return (
              <div key={hour} role="row" className={`${COLUMNS} border-b border-line last:border-b-0`}>
                <div role="rowheader" className="flex items-center justify-between gap-1 pr-2 pl-4 text-[11px] tabular-nums">
                  <span className="text-ink3">{clock(hour)}</span>
                  {best && change !== undefined && <span className="text-acc-ink">{signed(change)}</span>}
                </div>
                {days.map((d, c) => {
                  const day = dayId(d);
                  const items = byCell.get(`${day}|${hour}`) ?? [];
                  const top = items[0];
                  const on = !!picked && picked.day === day && (top ? picked.hour === undefined : picked.hour === hour);
                  const posted = top?.status === "posted";
                  const when = new Date(d);
                  when.setHours(hour, 0, 0, 0);
                  const name = top ? `#${top.seq} ${top.title ?? top.tweets[0]?.text?.slice(0, 40) ?? "Draft"}` : "";
                  const spoken = `${d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}, ${clock(hour)}`;
                  return (
                    <div key={day} role="gridcell" className={`min-w-0 border-l border-line ${best ? "bg-tint" : ""}`}>
                      <button
                        type="button"
                        data-slot={`${hour}-${c}`}
                        tabIndex={hour === row && c === col ? 0 : -1}
                        aria-pressed={on}
                        aria-label={
                          top
                            ? `${spoken}: ${items.map((it) => `#${it.seq} ${it.title ?? "Draft"}, ${it.status === "posted" ? "published" : "planned"}`).join("; ")}`
                            : `${spoken}: empty`
                        }
                        title={
                          change === undefined
                            ? undefined
                            : `${clock(hour)} — ${signed(change)} median likes among posts that already performed`
                        }
                        onFocus={() => setAt([hour, c])}
                        onClick={() => (top ? onDay(day) : onSlot(day, hour))}
                        onDoubleClick={() => !top && onPlan(when)}
                        style={{ height: HOUR_PX - 1 }}
                        className={`group flex w-full min-w-0 cursor-pointer items-center p-[3px] text-left hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "shadow-[inset_0_0_0_2px_var(--acc)]" : ""}`}
                      >
                        {top ? (
                          <>
                            <span className={`min-w-0 flex-1 truncate rounded border px-1.5 py-1 text-[11px] leading-4 text-ink ${posted ? "border-ink3 bg-raise" : "border-dashed border-ink3 bg-panel"}`}>
                              {name}
                            </span>
                            {items.length > 1 && <span className="shrink-0 pl-1 text-[11px] text-ink2">+{items.length - 1}</span>}
                          </>
                        ) : (
                          <Plus aria-hidden className="ml-1 size-3 text-acc-ink opacity-0 group-hover:opacity-100" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
