/**
 * Catalog entries for the "schedule" tool family — Scheduled free tasks and reminders.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../schedule.ts.
 *
 * Only free work can be scheduled: a scheduled run has nobody to show the spend card to, and every
 * spend asks every time. The descriptions say so, so the model offers the free version (an audit
 * with no paid checks) instead of promising a paid one on a timer.
 */

import type { ToolMeta } from "../types";

export const SCHEDULE_META: ToolMeta[] = [
  {
    name: "schedule_task",
    label: "Schedule a task",
    description:
      "Schedule a FREE task to repeat for this chat's property; it runs while RanknestAI is open (a run missed while it was closed runs once at the next launch) and notifies the user. kind: audit (crawl, no paid checks; params.max_pages), internal_links (params.source gsc|sitemap|kb), gsc_refresh, backup (to this computer), llms_refresh (no AI). cadence daily|weekly|monthly|once + weekday / day_of_month / date; time HH:MM local. The user approves on a card. Paid work (KB sync, Lighthouse, keyword or rank checks, AI writing) cannot be scheduled.",
    group: "plan",
    icon: "CalendarClock",
    navHref: "/settings/schedules",
    propertyScoped: true,
    companions: ["schedule_list"],
  },
  {
    name: "schedule_list",
    label: "List schedules",
    description:
      "List this chat's property's scheduled tasks and pending reminders: what runs, when (cadence and next run), the last run's result, paused or not, with the #ids schedule_update and schedule_cancel take. Free. Every property's schedules are on Settings → Schedules & reminders.",
    group: "plan",
    icon: "ListChecks",
    navHref: "/settings/schedules",
    propertyScoped: false,
    companions: ["schedule_update", "schedule_cancel"],
  },
  {
    name: "schedule_update",
    label: "Change a schedule",
    description:
      "Change one scheduled task or reminder by its #id (from schedule_list): pause (enabled false) or resume it, or change its cadence, weekday, day_of_month, date, time or max_pages. The user approves the change on a card first. The kind and the property never change: cancel it and schedule a new one instead.",
    group: "plan",
    icon: "CalendarCog",
    navHref: "/settings/schedules",
    propertyScoped: false,
    companions: ["schedule_list"],
  },
  {
    name: "schedule_cancel",
    label: "Cancel a schedule",
    description:
      "Delete one scheduled task or pending reminder by its #id (from schedule_list) — only when the user asks for it to stop. The user approves on a card first, every time. What earlier runs made (audit runs, backups, the reminder's planner note) is kept.",
    group: "plan",
    icon: "CalendarOff",
    navHref: "/settings/schedules",
    propertyScoped: false,
    companions: ["schedule_list"],
  },
  {
    name: "remind_me",
    label: "Set a reminder",
    description:
      "Set a reminder: a note on the user's Planner at that day and time, and an in-app notification (plus a system one, if allowed) when it comes due — while RanknestAI is open, else at the next launch. when: HH:MM or 9am (today, or tomorrow once past), 'tomorrow 9am', 'Friday 15:00', 'in 30 minutes' or an ISO time; day: optional YYYY-MM-DD or weekday for a bare time; text: what to remind about. Free.",
    group: "plan",
    icon: "BellRing",
    navHref: "/settings/schedules",
    propertyScoped: false,
    creates: true,
  },
];
