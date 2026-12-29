/**
 * Catalog entries for the "planner" tool family — Planner notes, checklists and documents on dates.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../planner.ts.
 *
 * Dated notes, reminders and to-dos belong here, not in the Brain (brain_remember is for lasting
 * facts and preferences): the descriptions say so on both sides, because "add a note for Friday"
 * used to land in the Brain and never on Friday.
 */

import type { ToolMeta } from "../types";

export const PLANNER_META: ToolMeta[] = [
  {
    name: "planner_add",
    label: "Add to Planner",
    description:
      "Put notes, checklists or an AI Flow document on dates in the user's Planner — use it for anything dated: a note, reminder or to-do for a day, or planning a week. notes: up to 20, each {day, markdown or checklist items, time HH:MM, color, title, remind_at (a notification then)}; day is YYYY-MM-DD, today, tomorrow or a weekday (Friday, next Monday), read as the user's local date. doc: {day, title} makes a new AI Flow document there, or {day, flow} puts an existing one (its id or #number) on that day. Free.",
    group: "plan",
    icon: "CalendarPlus",
    navHref: "/dashboard/planner",
    propertyScoped: false,
    creates: true,
  },
  {
    name: "planner_list",
    label: "Read Planner",
    description:
      "Read the user's Planner for a date range (from and to: YYYY-MM-DD, today, tomorrow or a weekday; at most 62 days): each day's notes with time, colour, done state and checklist progress, and document cards, with the ids planner_update and planner_remove take. detail: true adds each note's text. Only this chat's property's items are visible. Use it when the user asks what is planned, and before changing a note you have no id for.",
    group: "plan",
    icon: "CalendarRange",
    navHref: "/dashboard/planner",
    propertyScoped: false,
    companions: ["planner_update", "planner_remove"],
  },
  {
    name: "planner_update",
    label: "Change Planner note",
    description:
      "Change one Planner item by its id (from planner_list or planner_add): tick or untick a checklist item (its text or 1-based number), mark the note done or not done, replace its text, set its time, colour or reminder (remind_at, or 'none'), or move it to another day. Ticking and done happen at once; a text, time, colour or reminder change and a move are shown to the user on an approval card first. Locked items cannot be changed.",
    group: "plan",
    icon: "CalendarCheck",
    navHref: "/dashboard/planner",
    propertyScoped: false,
    companions: ["planner_list"],
  },
  {
    name: "planner_remove",
    label: "Remove from Planner",
    description:
      "Delete Planner notes or cards by id (one, or up to 20 in ids) — only when the user asks for them to go. The user approves on a card first, every time; locked items are never deleted, and a document card's AI Flow document is kept.",
    group: "plan",
    icon: "CalendarX",
    navHref: "/dashboard/planner",
    propertyScoped: false,
    companions: ["planner_list"],
  },
];
