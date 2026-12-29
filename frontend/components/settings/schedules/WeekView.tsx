"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ScheduleRecord } from "@/lib/schedule/types";
import { Button } from "../ui";
import { isFinished, rowTitle, STATUS } from "./rows";
import { dayKey, occurrences, weekDays, weekStart } from "./week";

const HOUR = 44;
const EVENT = 40;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const clock = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const offsetOf = (d: Date) => (d.getHours() + d.getMinutes() / 60) * HOUR;
const short = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * The same schedules as the list, on a week's hours. It works out when each is due from its cadence
 * (week.ts). Only a schedule's last run is recorded, so only that one shows its result.
 */
export function WeekView({
  schedules,
  selected,
  onSelect,
}: {
  schedules: ScheduleRecord[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  // A minute is enough for the "now" line.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  const today = dayKey(now);
  const days = useMemo(
    () =>
      weekDays(weekStart(now, offset)).map((day) => ({
        day,
        key: dayKey(day),
        events: occurrences(schedules, day, (EVENT / HOUR) * 60),
      })),
    // The week changes at midnight, not every minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schedules, offset, today],
  );

  // Open on the working day, or earlier when something is due before it.
  const first = Math.min(8, ...days.flatMap((d) => d.events.map((e) => e.at.getHours())));
  useEffect(() => {
    scroller.current?.scrollTo({ top: Math.max(0, first * HOUR - HOUR / 2) });
  }, [first, offset]);

  const columns = "grid grid-cols-7";
  return (
    <section aria-label="Week calendar" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-1.5">
        <h2 className="text-xs font-semibold text-ink" aria-live="polite">
          {short(days[0].day)} to {short(days[6].day)}
        </h2>
        <p className="min-w-0 flex-1 basis-60 text-[11px] leading-4 text-ink2">
          A dashed outline means its time has passed, or it is paused. Only the last run&apos;s result is kept.
        </p>
        <div className="flex items-center gap-1">
          <Button variant="quiet" className="rn-btn-icon" aria-label="Previous week" title="Previous week" onClick={() => setOffset((o) => o - 1)}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="quiet" onClick={() => setOffset(0)} disabled={offset === 0}>
            This week
          </Button>
          <Button variant="quiet" className="rn-btn-icon" aria-label="Next week" title="Next week" onClick={() => setOffset((o) => o + 1)}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>
      <div ref={scroller} tabIndex={0} aria-label="Hours" className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-acc">
        <div className="grid min-w-[740px] grid-cols-[52px_minmax(0,1fr)]">
          <span className="sticky top-0 z-[3] border-b border-line bg-panel" />
          <div className={`${columns} sticky top-0 z-[3] border-b border-line bg-panel`}>
            {days.map(({ day, key }) => (
              <div
                key={key}
                aria-current={key === today ? "date" : undefined}
                className={`flex justify-between gap-1.5 border-l border-line p-2 text-xs ${key === today ? "bg-tint" : "bg-sunk"}`}
              >
                <span className="font-medium text-ink">{day.toLocaleDateString(undefined, { weekday: "short" })}</span>
                <span className={key === today ? "font-semibold text-acc-ink" : "text-ink2"}>{short(day)}</span>
              </div>
            ))}
          </div>

          <div className="relative text-[11px] text-ink3" style={{ height: HOUR * 24 }} aria-hidden>
            {HOURS.slice(1).map((h) => (
              <span key={h} className="absolute right-2 -translate-y-1/2" style={{ top: h * HOUR }}>
                {String(h).padStart(2, "0")}:00
              </span>
            ))}
          </div>
          <div className={`${columns} relative`} style={{ height: HOUR * 24 }}>
            {HOURS.slice(1).map((h) => (
              <span key={h} aria-hidden className="absolute inset-x-0 h-px bg-line" style={{ top: h * HOUR }} />
            ))}
            {days.map(({ day, key, events }) => (
              <div key={key} className={`relative border-l border-line ${key === today ? "bg-tint/30" : ""}`}>
                {key === today && (
                  <span className="pointer-events-none absolute inset-x-0 z-[2] border-t-2 border-acc px-1 text-[11px] text-acc-ink" style={{ top: offsetOf(now) }}>
                    <span className="rounded-b bg-panel px-1">Now, {clock(now)}</span>
                  </span>
                )}
                {events.map(({ schedule: s, at, lane, lanes }) => {
                  const on = selected === s.id;
                  const past = at.getTime() <= now.getTime();
                  const paused = !s.enabled && !isFinished(s);
                  const last = s.lastResult && dayKey(new Date(s.lastResult.at)) === key ? STATUS[s.lastResult.status].label : null;
                  const state = last ?? (paused ? "Paused" : s.kind === "reminder" ? "Reminder" : "Task");
                  const label = `${rowTitle(s)}, ${day.toLocaleDateString(undefined, { weekday: "long" })} ${short(day)}, ${clock(at)}, ${state.toLowerCase()}`;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={on}
                      aria-label={label}
                      title={label}
                      onClick={() => onSelect(s.id)}
                      className={`absolute z-[1] flex cursor-pointer flex-col overflow-hidden rounded-[5px] border px-1.5 py-[3px] text-left text-xs leading-4 focus-visible:outline-2 focus-visible:outline-acc ${
                        past || paused ? "border-dashed" : ""
                      } ${on ? "border-acc bg-tint text-ink" : `border-line2 hover:border-ink3 ${past || paused ? "bg-panel text-ink2" : "bg-raise text-ink"}`}`}
                      style={{
                        top: Math.min(offsetOf(at), 24 * HOUR - EVENT) + 1,
                        height: EVENT,
                        left: `calc(${(lane / lanes) * 100}% + 3px)`,
                        width: `calc(${100 / lanes}% - 6px)`,
                      }}
                    >
                      <span className="truncate font-medium">{rowTitle(s)}</span>
                      <span className="truncate text-[11px]">
                        {clock(at)}, {state.toLowerCase()}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
