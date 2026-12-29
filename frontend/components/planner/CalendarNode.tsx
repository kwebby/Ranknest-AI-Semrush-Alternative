"use client";

import { memo, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useStore, type Node, type NodeProps, type ReactFlowState } from "@xyflow/react";
import { SiteText } from "@/components/v2/SiteIcon";
import {
  TEMPLATE,
  isNoteColor,
  parseDay,
  type NoteColor,
  type PlannerDaySummary,
  type PlannerPage,
  type TemplateLayout,
} from "@/lib/planner/types";
import { usePlanner } from "./context";
import { stripZoom } from "./interaction";

/**
 * The calendar printed on a planner page — the paper under everything the user adds.
 *
 * It is one xyflow node at the origin, behind every item (zIndex -1000), never saved, never
 * selectable. The node's wrapper has `pointer-events: none` (set by the board), and so does
 * everything in here except the day buttons, so panning, marquee-selecting and clicking "on the
 * calendar" all reach the pane underneath — the calendar is drawn, not interactive.
 *
 * Month and week pages list each day's notes from that day's OWN page (the dock's quick notes
 * land there), so the overview shows what is planned without opening every day. A day number,
 * a note line or "+N more" opens the day page; so does a click anywhere else in the day's cell,
 * which the board answers from the pane (interaction.ts boardClick) and lights up on hover
 * through each cell's `data-planner-day`. The day numbers stay the keyboard's way in.
 *
 * Sizes are canvas units from lib/planner/types TEMPLATE; the page is 1960 wide. Its thin lines
 * get thicker as the board zooms out, so they stay about a pixel wide on screen (Sheet).
 */

export interface CalendarData {
  page: PlannerPage;
  layout: TemplateLayout;
  days: Record<string, PlannerDaySummary>;
  /** Today's local "YYYY-MM-DD", refreshed by the board at midnight. */
  today: string;
  [key: string]: unknown;
}

export type CalendarNodeType = Node<CalendarData, "calendar">;

/** ISO-8601 week number (weeks start Monday; week 1 holds the year's first Thursday). */
export function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

/** "09:15" → "9:15 AM" / "09:15", as the user's locale writes times. */
export function formatTime(time: string | null | undefined): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  if (!m) return "";
  return new Date(2000, 0, 1, Number(m[1]), Number(m[2])).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

const hourLabel = (hour: number) =>
  new Date(2000, 0, 1, hour, 0).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const longDay = (key: string) =>
  parseDay(key)?.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) ?? key;

/** A clickable spot on the printed page — the only things on it that take the pointer. */
function PageButton({
  onClick,
  title,
  className = "",
  children,
}: {
  onClick: () => void;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`nopan nodrag pointer-events-auto transition-colors focus-visible:outline-[length:var(--ring)] focus-visible:outline-acc motion-reduce:transition-none ${className}`}
    >
      {children}
    </button>
  );
}

/**
 * The overview's type, per view. Everything here is in canvas units and the board opens fitted to
 * the page: a week (1114 units tall) lands at about two thirds size, a six-row month (1574) at
 * about half — 0.44 in the app's default window. So the month's printed text is set 1.6× the
 * week's, which puts both at about 10–12 px on screen (the month's was 7). Three note lines and
 * "+N more" still fit under the date in a 230-unit month cell.
 */
const OVERVIEW_TYPE = {
  month: {
    line: "gap-[9px] px-2 py-1 text-[23px]",
    icon: 22,
    more: "px-2 py-0.5 text-[23px] leading-tight",
    weekday: "text-[22px]",
    number: "h-10 min-w-10 px-1.5 text-[24px]",
    sub: "text-[22px]",
  },
  week: {
    // Every line is one step of the dotted paper tall (28), so the dots below the lists stay in rows across the week.
    line: "h-7 gap-[9px] px-2 text-[16px]",
    icon: 16,
    more: "flex h-7 items-center px-2 text-[16px]",
    weekday: "text-[17px]",
    number: "h-10 min-w-10 px-2 text-[21px]",
    sub: "text-[18px]",
  },
} as const;

/** The mark beside a note's line: its colour, in a shade that shows on both the light and the dark page. */
const DOT: Record<NoteColor, string> = {
  yellow: "#d9a21b",
  green: "#35b36a",
  blue: "#4b8fe8",
  pink: "#dd5a9c",
  purple: "#9575ec",
  orange: "#e4792f",
  white: "#8d949c",
};

/** The printed page's lines, its slanted lines over the neighbouring months' days, and its dotted paper. */
const LINE = "var(--hair) solid var(--line)";
const HATCH = "repeating-linear-gradient(135deg, color-mix(in srgb, var(--line) 42%, transparent) 0 2px, transparent 2px 15px)";
const DOTTED = "radial-gradient(var(--dots) 1.7px, transparent 1.7px)";

type OverviewView = keyof typeof OVERVIEW_TYPE;

/** Up to `max` of a day page's notes as one-liners, then "+N more". */
function NoteLines({
  day,
  summary,
  max,
  view,
}: {
  day: string;
  summary?: PlannerDaySummary;
  max: number;
  view: OverviewView;
}) {
  const { go } = usePlanner();
  const notes = summary?.notes ?? [];
  if (!notes.length) return null;
  const shown = notes.slice(0, max);
  const rest = notes.length - shown.length;
  const type = OVERVIEW_TYPE[view];
  return (
    <ul className={view === "month" ? "space-y-1" : ""}>
      {shown.map((n) => {
        return (
          <li key={n.id}>
            <PageButton
              onClick={() => go("day", day, n.id)}
              title={`Open “${n.title}” on ${longDay(day)}`}
              className={`flex w-full items-center rounded-[8px] text-left leading-tight text-ink hover:bg-raise ${type.line}`}
            >
              <span
                aria-hidden
                className="h-[0.58em] w-[0.58em] shrink-0 rounded-full"
                style={{ background: DOT[isNoteColor(n.color) ? n.color : "yellow"], opacity: n.done ? 0.45 : 1 }}
              />
              {n.time && <span className="shrink-0 tabular-nums text-ink3">{formatTime(n.time)}</span>}
              <span className={`min-w-0 truncate ${n.done ? "text-ink3 line-through" : ""}`}>
                {/* AI chat can write notes too, so only icons the app already has. */}
                <SiteText untrusted size={type.icon}>
                  {n.title}
                </SiteText>
              </span>
            </PageButton>
          </li>
        );
      })}
      {rest > 0 && (
        <li>
          <PageButton
            onClick={() => go("day", day)}
            title={`Open ${longDay(day)}, ${rest} more note${rest === 1 ? "" : "s"}`}
            className={`rounded-[8px] font-medium text-acc-ink hover:bg-raise ${type.more}`}
          >
            +{rest} more
          </PageButton>
        </li>
      )}
    </ul>
  );
}

/** The day number that opens the day page; a filled circle when it is today. */
function DayNumber({ day, isToday, muted, view }: { day: string; isToday: boolean; muted?: boolean; view: OverviewView }) {
  const { go } = usePlanner();
  const d = parseDay(day);
  return (
    <PageButton
      onClick={() => go("day", day)}
      title={`Open ${longDay(day)}`}
      // planner-day-number: the board shows it hovered while the pointer is anywhere in its cell
      // (today's filled circle keeps its own colours).
      className={`${isToday ? "" : "planner-day-number"} inline-flex items-center justify-center rounded-full font-semibold tabular-nums ${OVERVIEW_TYPE[view].number} ${
        isToday
          ? "bg-acc text-on-acc hover:bg-[color-mix(in_oklab,var(--acc)_88%,var(--ink))]"
          : muted
            ? "text-ink3 hover:bg-raise"
            : "text-ink hover:bg-raise"
      }`}
    >
      {d?.getDate()}
    </PageButton>
  );
}

/** How many of the day pages' notes fall inside the page's own period. */
function notesInPeriod(page: PlannerPage, days: Record<string, PlannerDaySummary>): number {
  let n = 0;
  for (const d of Object.values(days)) {
    const date = parseDay(d.day);
    if (date && date >= page.start && date <= page.end) n += d.notes.length;
  }
  return n;
}

function TitleBand({ page, layout, days, today }: CalendarData) {
  const { start } = page;
  const notes = notesInPeriod(page, days);
  const noteCount = notes ? `${notes} note${notes === 1 ? "" : "s"} planned` : "";
  let title: ReactNode;
  let sub: string;
  if (page.view === "month") {
    title = (
      <>
        {start.toLocaleDateString(undefined, { month: "long" })}{" "}
        <span className="font-normal text-ink3">{start.getFullYear()}</span>
      </>
    );
    sub = [`${page.end.getDate()} days`, noteCount].filter(Boolean).join(", ");
  } else if (page.view === "week") {
    title = page.label;
    sub = [`Week ${isoWeek(start)}`, noteCount].filter(Boolean).join(", ");
  } else {
    title = (
      <>
        {start.toLocaleDateString(undefined, { weekday: "long" })}{" "}
        <span className="font-normal text-ink3">
          {start.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}
        </span>
      </>
    );
    sub = `Week ${isoWeek(start)}`;
  }
  return (
    <div
      className="absolute inset-x-0 top-0 flex items-end justify-between gap-8 px-14 pb-[19px]"
      style={{ height: layout.headerHeight }}
    >
      <div className="min-w-0">
        <div className={`font-medium leading-tight text-ink3 ${OVERVIEW_TYPE[page.view === "month" ? "month" : "week"].sub}`}>{sub}</div>
        {/* Taller than its letters, so the box that shortens a long title doesn't cut the tails off "y" and "g". */}
        <h2 className="truncate text-[64px] font-semibold leading-[80px] tracking-[-0.028em] text-ink">{title}</h2>
      </div>
      {page.view === "day" && page.key === today && (
        <span className="mb-4 shrink-0 rounded-full bg-tint px-[17px] py-[7px] text-[17px] font-semibold leading-[22px] text-acc-ink">Today</span>
      )}
    </div>
  );
}

/** Today's outline, over the cell's paper and under its words. */
function TodayRing() {
  return <div aria-hidden className="absolute inset-0 border-solid border-acc opacity-75" style={{ borderWidth: "var(--ring)" }} />;
}

function MonthGrid({ page, layout, days, today }: CalendarData) {
  const row = layout.weekdayRow!;
  const weekdays = layout.cells.slice(0, 7).map((c) => parseDay(c.day)!);
  return (
    <>
      {weekdays.map((d, i) => (
        <div
          key={i}
          className={`absolute flex items-center px-5 font-medium ${i >= 5 ? "text-ink3" : "text-ink2"} ${OVERVIEW_TYPE.month.weekday}`}
          style={{ left: layout.cells[i].x, top: row.y, width: layout.cells[i].w, height: row.h }}
        >
          {d.toLocaleDateString(undefined, { weekday: "short" })}
        </div>
      ))}
      {layout.cells.map((c, i) => {
        const weekend = i % 7 >= 5;
        const isToday = c.day === today;
        return (
          <div
            key={c.day}
            data-planner-day={c.day}
            className={`absolute ${!c.inPeriod || weekend ? "bg-sunk" : ""}`}
            style={{
              left: c.x,
              top: c.y,
              width: c.w,
              height: c.h,
              borderTop: LINE,
              borderLeft: i % 7 ? LINE : undefined,
              backgroundImage: c.inPeriod ? undefined : HATCH,
            }}
          >
            {isToday && <TodayRing />}
            <div className="relative px-2.5 pt-2.5">
              <DayNumber day={c.day} isToday={isToday} muted={!c.inPeriod} view="month" />
            </div>
            <div className="relative px-2">
              <NoteLines day={c.day} summary={days[c.day]} max={3} view="month" />
            </div>
          </div>
        );
      })}
    </>
  );
}

function WeekColumns({ layout, days, today }: CalendarData) {
  const head = TEMPLATE.week.dayHeadH;
  return (
    <>
      {layout.cells.map((c, i) => {
        const d = parseDay(c.day)!;
        const isToday = c.day === today;
        return (
          <div
            key={c.day}
            data-planner-day={c.day}
            className={`absolute flex flex-col ${i >= 5 ? "bg-sunk" : ""}`}
            style={{
              left: c.x,
              top: c.y,
              width: c.w,
              height: c.h,
              borderTop: LINE,
              borderLeft: i ? LINE : undefined,
            }}
          >
            {isToday && <TodayRing />}
            <div className="relative flex shrink-0 items-center gap-[9px] px-3" style={{ height: head, borderBottom: LINE }}>
              <span className={`font-medium ${OVERVIEW_TYPE.week.weekday} ${isToday ? "text-acc-ink" : "text-ink3"}`}>
                {d.toLocaleDateString(undefined, { weekday: "short" })}
              </span>
              <DayNumber day={c.day} isToday={isToday} view="week" />
            </div>
            {!!days[c.day]?.notes.length && (
              <div className="relative shrink-0 px-2 pb-5 pt-2">
                <NoteLines day={c.day} summary={days[c.day]} max={6} view="week" />
              </div>
            )}
            {/* The paper's dots start under the day's notes, so they don't show through the words. */}
            <div
              aria-hidden
              className="min-h-0 flex-1"
              style={{ backgroundImage: DOTTED, backgroundSize: "28px 28px", backgroundPosition: "14px 14px" }}
            />
          </div>
        );
      })}
    </>
  );
}

/** Minutes since midnight, refreshed each minute — for the "now" line on today's schedule. */
function useNowMinutes(enabled: boolean): number {
  const [now, setNow] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      const d = new Date();
      setNow(d.getHours() * 60 + d.getMinutes());
    };
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}

/** Where the half-hour lines and the "now" line start, clear of the hours' labels. */
const NOW_X = 104;

function DaySchedule({ page, layout, today }: CalendarData) {
  const s = layout.schedule!;
  const notes = layout.notes!;
  const isToday = page.key === today;
  const now = useNowMinutes(isToday);
  const hours = Array.from({ length: s.toHour - s.fromHour + 1 }, (_, i) => s.fromHour + i);
  const nowY = s.y + ((now - s.fromHour * 60) / 60) * s.hourHeight;
  const showNow = isToday && nowY >= s.y && nowY <= s.y + s.h;
  const nowText = formatTime(`${String(Math.floor(now / 60)).padStart(2, "0")}:${String(now % 60).padStart(2, "0")}`);
  return (
    <>
      <div className="absolute bg-sunk" style={{ left: s.x, top: s.y, width: s.w, height: s.h, borderTop: LINE, borderRight: LINE }}>
        {hours.map((h, i) => (
          <div key={h} className="absolute inset-x-0" style={{ top: i * s.hourHeight, height: s.hourHeight }}>
            {i > 0 && <div className="absolute inset-x-0 top-0" style={{ borderTop: LINE }} />}
            <div className="absolute right-0" style={{ top: s.hourHeight / 2, left: NOW_X, borderTop: "var(--hair) dashed var(--line)" }} />
            <span className="absolute left-5 top-[7px] text-[16px] font-medium leading-5 tabular-nums text-ink3">{hourLabel(h)}</span>
          </div>
        ))}
      </div>
      <div
        aria-hidden
        className="absolute"
        style={{
          left: notes.x,
          top: notes.y,
          width: notes.w,
          height: notes.h,
          borderTop: LINE,
          backgroundImage: DOTTED,
          backgroundSize: "28px 28px",
          backgroundPosition: "14px 14px",
        }}
      />
      {showNow && (
        <div
          role="img"
          aria-label={`The time now is ${nowText}`}
          className="absolute flex h-3 items-center"
          style={{ left: s.x + NOW_X, top: nowY - 6, width: s.w - NOW_X }}
        >
          <span className="h-3 w-3 shrink-0 rounded-full bg-acc" />
          <span className="h-[2.5px] flex-1 bg-acc" />
          <span className="shrink-0 rounded-l-full bg-acc px-[9px] py-0.5 text-[14px] font-semibold leading-5 tabular-nums text-on-acc">{nowText}</span>
        </div>
      )}
    </>
  );
}

const zoomStep = (s: ReactFlowState) => stripZoom(s.transform[2]);
const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/**
 * The sheet of paper. It sets `--hair` (a line about a pixel wide on screen) and `--ring` (today's
 * outline and the focus ring) from the zoom, a step at a time as the connection strips do, so a
 * zoom re-renders only this element: what's printed on it is passed in, already drawn.
 */
function Sheet({ layout, label, children }: { layout: TemplateLayout; label: string; children: ReactNode }) {
  const zoom = useStore(zoomStep);
  const style = {
    width: layout.width,
    height: layout.height,
    "--hair": px(Math.max(1, 0.9 / zoom)),
    "--ring": px(Math.max(3, 1.6 / zoom)),
    boxShadow: "0 0 0 var(--hair) var(--line2), 0 24px 70px rgb(0 0 0 / 0.28)",
  } as CSSProperties;
  return (
    <div role="group" aria-label={label} className="pointer-events-none relative select-none overflow-hidden rounded-[24px] bg-panel" style={style}>
      {children}
    </div>
  );
}

function CalendarNodeImpl({ data }: NodeProps<CalendarNodeType>) {
  const { layout, page } = data;
  return (
    <Sheet layout={layout} label={`${page.label}, planner page`}>
      <TitleBand {...data} />
      {page.view === "month" && <MonthGrid {...data} />}
      {page.view === "week" && <WeekColumns {...data} />}
      {page.view === "day" && <DaySchedule {...data} />}
    </Sheet>
  );
}

export const CalendarNode = memo(CalendarNodeImpl);
