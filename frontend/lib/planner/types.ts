/**
 * The Planner — shared contract between the board, its API routes and the quick-note dock.
 *
 * A planner is a set of PAGES, one per period, like a paper planner's spreads: a month page
 * (`month:2026-09`), a week page keyed by its Monday (`week:2026-09-21`) and a day page
 * (`day:2026-09-24`). Each page is its own drawing board with the calendar printed on it; an
 * item placed inside a day's cell (or anywhere on a day page) belongs to that day. Items are
 * stored one row each (planner_items), so the board saves only what changed and a quick note
 * added from the dock never races the open board's autosave.
 *
 * Dates are the user's LOCAL calendar days ("YYYY-MM-DD"), never UTC instants: a note for
 * Thursday is Thursday wherever the laptop is. Weeks start on Monday, as X Master's calendar
 * does (components/xmaster/WeekCalendar.tsx).
 *
 * Pure — no React, no database — so the server routes and the client share it.
 */

import { togglesAsText } from "@/lib/pictures/editor/markdown";

export type PlannerView = "month" | "week" | "day";

export const PLANNER_VIEWS: readonly PlannerView[] = ["month", "week", "day"];

/* ------------------------------------------------------------------ local dates */

const pad = (n: number) => String(n).padStart(2, "0");

/** A local calendar day as "YYYY-MM-DD". */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local midnight of a "YYYY-MM-DD" key, or null when it is not one. */
export function parseDay(key: string | null | undefined): Date | null {
  const m = DAY_RE.exec(String(key ?? "").trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3])
    ? d
    : null;
}

export const isDayKey = (key: unknown): key is string => typeof key === "string" && parseDay(key) !== null;

export const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export const addMonths = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth() + n, 1);

/** The Monday on or before `d`. */
export const weekStart = (d: Date): Date => addDays(d, -((d.getDay() + 6) % 7));

export const monthStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), 1);

export const today = (): Date => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

/* ------------------------------------------------------------------ pages */

export interface PlannerPage {
  view: PlannerView;
  /** "2026-09" (month), the Monday "2026-09-21" (week) or "2026-09-24" (day). */
  key: string;
  /** `${view}:${key}` — the id items are stored under. */
  id: string;
  /** First and last local day the page covers (inclusive). */
  start: Date;
  end: Date;
  /** "September 2026", "21 – 27 Sep 2026", "Thursday 24 September 2026". */
  label: string;
}

/** The page of `view` that contains `date`. */
export function pageFor(view: PlannerView, date: Date): PlannerPage {
  if (view === "month") {
    const start = monthStart(date);
    const end = addDays(addMonths(start, 1), -1);
    const key = `${start.getFullYear()}-${pad(start.getMonth() + 1)}`;
    return {
      view,
      key,
      id: `month:${key}`,
      start,
      end,
      label: start.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    };
  }
  if (view === "week") {
    const start = weekStart(date);
    const end = addDays(start, 6);
    // formatRange writes "Sep 21 – 27, 2026" or "21–27 Sep 2026" as the user's locale does.
    const fmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
    const label =
      typeof fmt.formatRange === "function"
        ? fmt.formatRange(start, end)
        : `${fmt.format(start)} – ${fmt.format(end)}`;
    return { view, key: dayKey(start), id: `week:${dayKey(start)}`, start, end, label };
  }
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return {
    view,
    key: dayKey(start),
    id: `day:${dayKey(start)}`,
    start,
    end: start,
    label: start.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  };
}

const PAGE_RE = /^(month|week|day):(\d{4}-\d{2}(?:-\d{2})?)$/;

/** A page id back into its page, or null when malformed. Week keys are snapped to their Monday. */
export function parsePageId(id: string | null | undefined): PlannerPage | null {
  const m = PAGE_RE.exec(String(id ?? "").trim());
  if (!m) return null;
  const view = m[1] as PlannerView;
  if (view === "month") {
    const d = parseDay(`${m[2]}-01`);
    return d && m[2].length === 7 ? pageFor("month", d) : null;
  }
  const d = parseDay(m[2]);
  if (!d) return null;
  const page = pageFor(view, d);
  return page.id === `${view}:${m[2]}` ? page : null;
}

/** Step a page forward or back by one period. */
export const stepPage = (page: PlannerPage, dir: 1 | -1): PlannerPage =>
  page.view === "month"
    ? pageFor("month", addMonths(page.start, dir))
    : pageFor(page.view, addDays(page.start, dir * (page.view === "week" ? 7 : 1)));

/* ------------------------------------------------------------------ the printed calendar */

/** One day's box on a page, in canvas (flow) coordinates. */
export interface DayCell {
  day: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** False for the leading/trailing days a month grid shows from the neighbouring months. */
  inPeriod: boolean;
}

export interface TemplateLayout {
  view: PlannerView;
  width: number;
  height: number;
  /** Height of the title band at the top of every page. */
  headerHeight: number;
  /** Month only: the weekday-name row between the title band and the grid. */
  weekdayRow?: { y: number; h: number };
  cells: DayCell[];
  /** Day only: the schedule column (hour lines) and the free notes area beside it. */
  schedule?: { x: number; y: number; w: number; h: number; fromHour: number; toHour: number; hourHeight: number };
  notes?: { x: number; y: number; w: number; h: number };
}

export const TEMPLATE = {
  width: 1960,
  header: 150,
  month: { cellH: 230, weekdayH: 44 },
  week: { dayHeadH: 64, bodyH: 900 },
  day: { scheduleW: 380, fromHour: 6, toHour: 23, hourHeight: 56 },
} as const;

export function templateFor(page: PlannerPage): TemplateLayout {
  const { width, header } = TEMPLATE;
  const colW = width / 7;
  if (page.view === "month") {
    const first = weekStart(page.start);
    const rows = Math.ceil(((page.start.getDay() + 6) % 7 + page.end.getDate()) / 7);
    const top = header + TEMPLATE.month.weekdayH;
    const cells: DayCell[] = [];
    for (let i = 0; i < rows * 7; i++) {
      const d = addDays(first, i);
      cells.push({
        day: dayKey(d),
        x: (i % 7) * colW,
        y: top + Math.floor(i / 7) * TEMPLATE.month.cellH,
        w: colW,
        h: TEMPLATE.month.cellH,
        inPeriod: d.getMonth() === page.start.getMonth(),
      });
    }
    return {
      view: "month",
      width,
      height: top + rows * TEMPLATE.month.cellH,
      headerHeight: header,
      weekdayRow: { y: header, h: TEMPLATE.month.weekdayH },
      cells,
    };
  }
  if (page.view === "week") {
    const h = TEMPLATE.week.dayHeadH + TEMPLATE.week.bodyH;
    const cells = Array.from({ length: 7 }, (_, i) => ({
      day: dayKey(addDays(page.start, i)),
      x: i * colW,
      y: header,
      w: colW,
      h,
      inPeriod: true,
    }));
    return { view: "week", width, height: header + h, headerHeight: header, cells };
  }
  const { scheduleW, fromHour, toHour, hourHeight } = TEMPLATE.day;
  const bodyH = (toHour - fromHour + 1) * hourHeight;
  return {
    view: "day",
    width,
    height: header + bodyH,
    headerHeight: header,
    cells: [{ day: page.key, x: 0, y: header, w: width, h: bodyH, inPeriod: true }],
    schedule: { x: 0, y: header, w: scheduleW, h: bodyH, fromHour, toHour, hourHeight },
    notes: { x: scheduleW, y: header, w: width - scheduleW, h: bodyH },
  };
}

/**
 * The day a canvas point falls on. A day page owns everything placed on it; on a month or
 * week page it is the cell under the point, or null outside the grid (the title band).
 */
export function dayAt(page: PlannerPage, layout: TemplateLayout, x: number, y: number): string | null {
  if (page.view === "day") return page.key;
  const cell = layout.cells.find((c) => x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h);
  return cell ? cell.day : null;
}

/** Day page only: "HH:MM" for a y on the schedule column, snapped to 15 minutes. */
export function timeAt(layout: TemplateLayout, y: number): string | null {
  const s = layout.schedule;
  if (!s || y < s.y || y >= s.y + s.h) return null;
  const minutes = Math.round(((y - s.y) / s.hourHeight) * 4) * 15 + s.fromHour * 60;
  const clamped = Math.min(Math.max(minutes, s.fromHour * 60), s.toHour * 60 + 45);
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

/* ------------------------------------------------------------------ items */

/**
 * One stored object on a page: an xyflow node or edge, serialised. `data` is the node or edge
 * itself minus transient UI state (selected, dragging, measured) — the board rebuilds from it.
 */
export interface PlannerItemRecord {
  id: string;
  /** The page id it lives on (`day:2026-09-24`). */
  page: string;
  /** The node's type ("note", "sticker", "draw"…) or "edge". */
  kind: string;
  /** The local day it belongs to, or null (page title band, connectors). */
  day: string | null;
  data: Record<string, unknown>;
  updatedAt?: string;
}

/** PUT /api/planner — only what changed since the last save. */
export interface PlannerSaveBody {
  page: string;
  upserts: PlannerItemRecord[];
  deletes: string[];
}

export interface PlannerPageResponse {
  page: string;
  items: PlannerItemRecord[];
}

/** One day as the month and week pages preview it (GET /api/planner/days). */
export interface PlannerDaySummary {
  day: string;
  /** Items dated this day on ANY page. */
  count: number;
  /** The day page's notes, for the month cell's list and the "on this day" strip. */
  notes: { id: string; page: string; title: string; color?: string; time?: string | null; done?: boolean }[];
  docs: number;
}

export interface PlannerDaysResponse {
  days: Record<string, PlannerDaySummary>;
}

/** POST /api/planner/note — the dock's quick note, placed on that day's page. */
export interface QuickNoteBody {
  day: string;
  time?: string | null;
  markdown: string;
  color?: NoteColor;
}

export interface QuickNoteResponse {
  item: PlannerItemRecord;
}

/** POST /api/planner/doc — a new AI Flow document created from the board. */
export interface PlannerDocCreateBody {
  title?: string;
}

export interface PlannerDocInfo {
  flowId: string;
  seq: number;
  nodeId: string;
  title: string;
}

/** GET /api/planner/doc?flowId=&nodeId= — the document as AI Flow currently has it. */
export interface PlannerDocState {
  exists: boolean;
  flow?: { id: string; seq: number; name: string; updatedAt: string; property: string | null };
  /** The flow node this planner card shows (its FlowNodeData). */
  node?: { id: string; data: Record<string, unknown> };
}

/** PATCH /api/planner/doc — merge fields into that one flow node (title also renames the flow). */
export interface PlannerDocPatchBody {
  flowId: string;
  nodeId: string;
  patch: Record<string, unknown>;
  /** Save only onto this `data.ver` of the node (409 `stale` otherwise): the editor's copy is not older. */
  ifVer?: number;
}

/* ------------------------------------------------------------------ node data */

export const NOTE_COLORS = {
  yellow: { light: "#fef3c7", dark: "#3d3210", ink: "#92400e", label: "Yellow" },
  green: { light: "#dcfce7", dark: "#0f3a22", ink: "#166534", label: "Green" },
  blue: { light: "#dbeafe", dark: "#132b4a", ink: "#1e40af", label: "Blue" },
  pink: { light: "#fce7f3", dark: "#401530", ink: "#9d174d", label: "Pink" },
  purple: { light: "#ede9fe", dark: "#2a1f4a", ink: "#5b21b6", label: "Purple" },
  orange: { light: "#ffedd5", dark: "#42230d", ink: "#9a3412", label: "Orange" },
  white: { light: "#ffffff", dark: "#12301f", ink: "#14532d", label: "Plain" },
} as const;

export type NoteColor = keyof typeof NOTE_COLORS;

export const isNoteColor = (c: unknown): c is NoteColor => typeof c === "string" && c in NOTE_COLORS;

/** A rich-text note (BlockNote, stored as markdown). */
export interface PlannerNoteData {
  kind: "note";
  markdown: string;
  color?: NoteColor;
  /** "HH:MM" on the day it belongs to, when it is timed. */
  time?: string | null;
  done?: boolean;
  w?: number;
  h?: number;
  locked?: boolean;
  [key: string]: unknown;
}

/** An emoji sticker or a rubber-stamp label ("DONE", "URGENT"). */
export interface PlannerStickerData {
  kind: "sticker";
  emoji?: string;
  stamp?: { label: string; color: string };
  rotation?: number;
  w?: number;
  h?: number;
  locked?: boolean;
  [key: string]: unknown;
}

/** A social or AI brand mark (components/icons/brands.tsx). */
export interface PlannerLogoData {
  kind: "logo";
  brand: string;
  /** Drawn on a rounded tile rather than bare. */
  tile?: boolean;
  w?: number;
  h?: number;
  locked?: boolean;
  [key: string]: unknown;
}

/** A card for an AI Flow document — the document itself lives in the flows table. */
export interface PlannerDocData {
  kind: "doc";
  flowId: string;
  seq: number;
  nodeId: string;
  /** Last title seen, so the card renders before (or without) the fetch. */
  title?: string;
  w?: number;
  h?: number;
  locked?: boolean;
  [key: string]: unknown;
}

/** A connector's look. */
export interface PlannerEdgeData {
  color?: string;
  dashed?: boolean;
  arrow?: "end" | "both" | "none";
  label?: string;
  [key: string]: unknown;
}

/**
 * Whether the server will save a note this long. It allows 200 KB for an item (PLANNER_LIMITS.dataBytes),
 * as JSON, and this leaves room for the rest of it.
 */
export const fitsInNote = (markdown: string): boolean => {
  const room = 196 * 1024;
  return markdown.length <= room && new TextEncoder().encode(JSON.stringify(markdown)).length <= room;
};

/** The first line of a note's markdown (or a toggle's title), as plain text — its title in lists and the Brain. */
export function noteTitle(markdown: string | null | undefined, max = 80): string {
  for (const raw of togglesAsText(String(markdown ?? "")).split("\n")) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|>\s*)/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~\\]/g, "")
      .trim();
    // Never half an emoji, which would be saved or shown as "�".
    if (line) return line.length > max ? `${line.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…` : line;
  }
  return "";
}

/** The planner route for a day (and optionally one item on it). */
export const plannerHref = (view: PlannerView, day: string, focus?: string): string =>
  `/dashboard/planner?view=${view}&date=${day}${focus ? `&focus=${encodeURIComponent(focus)}` : ""}`;
