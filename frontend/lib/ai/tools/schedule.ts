/**
 * The "schedule" tool family — Scheduled free tasks and reminders. Catalog entries: ./meta/schedule.ts; services: ./svc/schedule.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 *  - schedule_task saves a task that repeats (or runs once) for the chat's property, after an
 *    approval card that says exactly what will run and when ("Every Monday 09:00: audit kelmio.example
 *    (up to 500 pages, no paid checks)"). Only FREE kinds: a scheduled run happens with nobody there
 *    to approve a spend, and every spend asks every time with no off switch — so a knowledge-base
 *    sync (embeddings), Lighthouse, AI visibility, keyword / rank / SERP lookups and anything an AI
 *    model writes are refused with the reason. The ticker (lib/schedule/ticker) runs it while the
 *    app is open; a run missed while it was closed runs once at the next launch.
 *  - schedule_list reads this property's schedules and pending reminders, framed as data.
 *  - schedule_update (pause, resume, cadence, time, page cap) and schedule_cancel (delete) change the
 *    user's standing settings, so each shows an approval card first.
 *  - remind_me puts a note on the Planner with a reminder (planner_add's own path, so its rule on
 *    outside text applies: no card unless the answer read text the user did not write).
 *
 * Every schedule belongs to the chat's property (ctx.siteUrl) and Brain (ctx.scope), never to an
 * argument; a chat sees and changes only its own property's schedules, while Settings → Schedules &
 * reminders shows every property's. Results carry no `raw`: a schedule is not a finding for the Brain.
 *
 * Server-only.
 */

import { normalizeDomain } from "@/lib/audit/domain";
import { scopeLabel } from "@/lib/brain/scope";
import { cadenceWords, localClock, localKey, nextRunAfter, validCadence, weekdayOf } from "@/lib/schedule/cadence";
import {
  describeCadence,
  describeTask,
  notSchedulableReason,
  scheduleLine,
  siteLabel,
  whenLabel,
  type Cadence,
  type ScheduleKind,
  type ScheduleParams,
  type ScheduleRecord,
} from "@/lib/schedule/types";
import { parseWhen } from "@/lib/schedule/when";
import { artifact, asData, askApproval, bool, clean, define, fitLines, hint, isToolResult, num, scopeOf, stopped, str } from "./kit";
import { parseTime, plannerAdd, resolveDay } from "./planner";
import { services } from "./services";
import type { ToolArgs, ToolContext, ToolDefinition, ToolParameterSchema, ToolResult, ToolSummary } from "./types";

const HREF = "/settings/schedules";
const PLACE = "Settings → Schedules & reminders";
/** Tasks one property may have (reminders are counted apart). */
const MAX_TASKS = 20;
/** The route cuts each tool message at 4,000 characters of JSON; stay under it with room to spare. */
const RESULT_MAX = 3800;
/** A reminder further out than this is a typo more often than a plan. */
const MAX_AHEAD_MS = 2 * 366 * 86_400_000;

type TaskKind = Exclude<ScheduleKind, "reminder">;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const NO_DB = (): ToolResult => hint("The schedules database isn't available right now, so nothing was changed.", HREF, "Say so in one line; the user can try again in a moment.");

const brainName = (scope: string): string => (scope ? scopeLabel(scope) : "General");

function fit(summary: ToolSummary): ToolResult {
  const out: ToolSummary = { ...summary, ...(summary.table ? { table: { ...summary.table, rows: [...summary.table.rows] } } : {}) };
  while (JSON.stringify(out).length > RESULT_MAX && out.table?.rows.length) out.table.rows.pop();
  if (out.table && !out.table.rows.length) delete out.table;
  const over = JSON.stringify(out).length - RESULT_MAX;
  if (over > 0 && out.note) out.note = `${out.note.slice(0, Math.max(200, out.note.length - over - 20))}…`;
  return { summary: out };
}

/* ───────────────────────────── kinds and params ───────────────────────────── */

const KIND_ALIASES: Record<string, TaskKind> = {
  audit: "audit",
  site_audit: "audit",
  seo_audit: "audit",
  technical_audit: "audit",
  crawl: "audit",
  site_crawl: "audit",
  audit_crawl: "audit",
  internal_links: "internal_links",
  internal_link: "internal_links",
  internal_links_crawl: "internal_links",
  internal_linking: "internal_links",
  links: "internal_links",
  link_crawl: "internal_links",
  gsc_refresh: "gsc_refresh",
  gsc: "gsc_refresh",
  gsc_sync: "gsc_refresh",
  search_console: "gsc_refresh",
  search_console_refresh: "gsc_refresh",
  search_console_sync: "gsc_refresh",
  report_refresh: "gsc_refresh",
  reports_refresh: "gsc_refresh",
  refresh_reports: "gsc_refresh",
  backup: "backup",
  backups: "backup",
  backup_now: "backup",
  local_backup: "backup",
  llms_refresh: "llms_refresh",
  llms: "llms_refresh",
  llms_txt: "llms_refresh",
  llmstxt: "llms_refresh",
  llms_txt_refresh: "llms_refresh",
};

const kindOf = (value: string): TaskKind | null => KIND_ALIASES[value.trim().toLowerCase().replace(/[\s.-]+/g, "_")] ?? null;

const FREE_KINDS = "audit (a crawl with no paid checks), internal_links, gsc_refresh, backup (to this computer), llms_refresh (no AI)";

/** The params a schedule keeps, checked; or why it cannot be scheduled (a paid switch asked for). */
async function paramsFor(kind: TaskKind, args: ToolArgs, ctx: ToolContext): Promise<ScheduleParams | ToolResult> {
  let p: unknown = args.params;
  if (typeof p === "string") {
    try {
      p = JSON.parse(p);
    } catch {
      p = {};
    }
  }
  const given: Obj = { ...(isObj(p) ? p : {}), ...Object.fromEntries(["max_pages", "source", "cwv", "lighthouse", "ai_visibility", "use_ai", "domain"].filter((k) => args[k] !== undefined).map((k) => [k, args[k]])) };
  const on = (k: string) => bool(given[k], false);
  // A target other than the chat's own property is never scheduled: unattended crawls go to the site the user chose.
  const domain = str(given.domain);
  if (domain && normalizeDomain(domain) !== normalizeDomain(ctx.siteUrl ?? "")) {
    return hint(
      `Not scheduled: scheduled tasks run for this chat's property (${siteLabel(ctx.siteUrl)}) only, not ${clean(domain, 60)}.`,
      HREF,
      "Nothing was saved. To schedule work for another site, the user opens a chat with that property selected in the header picker.",
    );
  }
  const paid = (reason: string, free: string) =>
    hint(`Not scheduled: ${reason}.`, HREF, `Nothing was saved. A scheduled run has nobody to approve a spend, and every spend asks every time, so only free work can be scheduled. ${free}`);
  if (kind === "audit") {
    if (on("cwv") || on("lighthouse")) return paid(notSchedulableReason("lighthouse")!, "Offer the same audit with no paid checks (the default for a schedule).");
    if (on("ai_visibility")) return paid(notSchedulableReason("ai_visibility")!, "Offer the same audit with no paid checks (the default for a schedule).");
    let fallback = 150;
    try {
      fallback = (await services().getAuditSettings(normalizeDomain(ctx.siteUrl ?? "")))?.config.crawl.maxPages ?? 150;
    } catch {
      fallback = 150;
    }
    return { max_pages: num(given.max_pages, fallback, 1, 5000) };
  }
  if (kind === "internal_links") {
    const source = str(given.source).toLowerCase() || "gsc";
    if (!["gsc", "sitemap", "kb"].includes(source)) return hint(`Not scheduled: "${clean(source, 30)}" is not a page source — use gsc, sitemap or kb.`, HREF);
    return { source };
  }
  if (kind === "llms_refresh") {
    if (on("use_ai")) return paid("the llms.txt AI summary is written by your AI model, which spends", "Offer the rebuild without the AI summary (built from the pages' own titles and descriptions).");
    const source = str(given.source).toLowerCase() || "gsc";
    if (!["gsc", "crawl"].includes(source)) return hint(`Not scheduled: "${clean(source, 30)}" is not a page source for llms.txt — use gsc or crawl.`, HREF);
    return { max_pages: num(given.max_pages, 120, 1, 2000), source };
  }
  return {};
}

/* ───────────────────────────── when ───────────────────────────── */

const now = (): number => services().now();

/**
 * The cadence the model asked for, on top of `base` (schedule_update) or from nothing. Fields of
 * their own (weekday, day_of_month, date) win over what the cadence words say.
 */
function cadenceFrom(args: ToolArgs, base: Cadence | null): Cadence | string {
  const words = args.cadence === undefined || args.cadence === "" ? null : cadenceWords(args.cadence);
  if (args.cadence !== undefined && args.cadence !== "" && !words) {
    return `"${clean(args.cadence, 40)}" is not a cadence — use daily, weekly (with weekday), monthly (with day_of_month) or once (with date)`;
  }
  const given = (k: string) => args[k] !== undefined && args[k] !== null && args[k] !== "";
  const every: Cadence["every"] =
    words?.every ?? (base ? base.every : given("date") ? "once" : given("weekday") ? "weekly" : given("day_of_month") ? "monthly" : "daily");
  const timeRaw = given("time") ? args.time : base ? base.time : "09:00";
  const time = String(timeRaw).trim().toLowerCase() === "noon" ? "12:00" : parseTime(timeRaw);
  if (typeof time !== "string") return `"${clean(timeRaw, 20)}" is not a time — use HH:MM (24-hour), e.g. 09:00`;
  const c: Cadence = { every, time };
  if (every === "weekly") {
    const wd = given("weekday") ? weekdayOf(args.weekday) : (words?.weekday ?? (base?.every === "weekly" ? base.weekday : 1));
    if (wd === null || wd === undefined) return `"${clean(args.weekday, 20)}" is not a weekday`;
    c.weekday = wd;
  }
  if (every === "monthly") {
    const day = given("day_of_month") ? num(args.day_of_month, NaN, 1, 31) : (words?.monthDay ?? (base?.every === "monthly" ? base.monthDay : 1));
    if (!Number.isFinite(day)) return `"${clean(args.day_of_month, 10)}" is not a day of the month (1–31)`;
    c.monthDay = day;
  }
  if (every === "once") {
    const today = new Date(now());
    const day = given("date") ? resolveDay(args.date, today) : base?.every === "once" ? (base.date ?? null) : null;
    if (!day) return given("date") ? `"${clean(args.date, 30)}" is not a day I can read — give YYYY-MM-DD, tomorrow or a weekday` : "a one-time schedule needs its date (YYYY-MM-DD, tomorrow or a weekday)";
    c.date = day;
  }
  return validCadence(c) ? c : "that cadence is incomplete";
}

/* ───────────────────────────── whose schedules ───────────────────────────── */

/** A schedule of this chat's Brain by its #number or id, or null (none, or another property's). */
async function ownSchedule(ref: unknown, ctx: ToolContext): Promise<ScheduleRecord | null> {
  const text = str(ref).replace(/^\[|\]$/g, "");
  if (!text) return null;
  const found = await services().scheduleGet(text);
  return found && found.scope === scopeOf(ctx) ? found : null;
}

const notFound = (ref: unknown, ctx: ToolContext): ToolResult =>
  hint(
    `There is no schedule "${clean(ref, 40)}" for ${brainName(scopeOf(ctx))}.`,
    HREF,
    "Use schedule_list for the #ids. Only this chat's property's schedules can be read or changed from here; every property's are in Settings → Schedules & reminders.",
  );

const statusWord: Record<string, string> = {
  running: "running now",
  done: "done",
  error: "failed",
  skipped: "skipped",
  interrupted: "cut off",
  waiting: "waiting",
};

function listLine(s: ScheduleRecord): string {
  const state = !s.enabled ? (s.kind === "reminder" ? "done" : "paused") : `next ${whenLabel(s.nextRun)}`;
  const last = s.lastResult ? ` · last: ${statusWord[s.lastResult.status] ?? s.lastResult.status} ${whenLabel(s.lastResult.at)} — ${clean(s.lastResult.summary, 140)}` : s.kind === "reminder" ? "" : " · not run yet";
  return `- [#${s.seq}] ${clean(scheduleLine(s), 200)} · ${state}${last}`;
}

/* ───────────────────────────── schedule_task ───────────────────────────── */

export const scheduleTaskParams: ToolParameterSchema = {
  type: "object",
  properties: {
    kind: { type: "string", description: `What to run — free tasks only: ${FREE_KINDS}.` },
    params: {
      type: "object",
      description: "audit: {max_pages 1–5000 (default the site's saved setting)}; internal_links: {source gsc|sitemap|kb}; llms_refresh: {max_pages ≤ 2000, source gsc|crawl}. Others take none.",
      properties: {
        max_pages: { type: "number", description: "Pages to crawl or read." },
        source: { type: "string", description: "Where the page list comes from." },
      },
    },
    cadence: { type: "string", description: "daily, weekly, monthly or once (also 'every monday', 'monthly on the 15th')." },
    weekday: { type: "string", description: "weekly: monday … sunday. Default Monday." },
    day_of_month: { type: "number", description: "monthly: 1–31 (a shorter month runs on its last day). Default 1." },
    date: { type: "string", description: "once: YYYY-MM-DD, tomorrow or a weekday." },
    time: { type: "string", description: "The user's local time, HH:MM (24-hour). Default 09:00." },
  },
  required: ["kind", "cadence"],
};

export async function scheduleTask(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const scope = scopeOf(ctx);
  if (!ctx.siteUrl || /^x:@/i.test(scope)) {
    return hint(
      "Not scheduled: a scheduled task belongs to a website property, and this chat has none selected.",
      "/properties",
      "Nothing was saved. The user picks the site in the header picker (or opens a chat about it) and asks again.",
    );
  }
  const rawKind = str(args.kind, args.task, args.type);
  if (!rawKind) return hint(`Which task? Free tasks that can be scheduled: ${FREE_KINDS}.`, HREF);
  if (/^remind/i.test(rawKind)) return hint("Not scheduled: for a reminder, use remind_me (it puts a note on the Planner with a notification).", HREF);
  const kind = kindOf(rawKind);
  if (!kind) {
    const why = notSchedulableReason(rawKind);
    return hint(
      why ? `Not scheduled: ${why}.` : `Not scheduled: "${clean(rawKind, 40)}" is not a task that can be scheduled.`,
      HREF,
      `Nothing was saved. Only free tasks can be scheduled — ${FREE_KINDS} — because a scheduled run has nobody to approve a spend, and every spend asks every time. Tell the user why in one line, and offer a free task or to run it now instead.`,
    );
  }
  const params = await paramsFor(kind, args, ctx);
  if (isToolResult(params)) return params;
  const cadence = cadenceFrom(args, null);
  if (typeof cadence === "string") return hint(`Not scheduled: ${cadence}.`, HREF);
  const first = nextRunAfter(cadence, now());
  if (!first) return hint(`Not scheduled: ${whenLabel(new Date(`${cadence.date}T${cadence.time}`))} has already passed.`, HREF, "Ask for a time that is still to come.");

  const existing = await svc.scheduleList({ scope });
  if (!existing) return NO_DB();
  const line = `${describeCadence(cadence)}: ${describeTask(kind, params, ctx.siteUrl)}`;
  const same = await svc.scheduleFindSame({ scope, kind, params, cadence });
  if (same) {
    return fit({
      headline: `Already scheduled: ${clean(line, 200)}`,
      note: `#${same.seq} already does exactly this (next run ${whenLabel(same.nextRun)}); nothing new was saved. Tell the user in one line.`,
      link: { href: HREF, label: "Open Schedules" },
    });
  }
  if (existing.filter((s) => s.kind !== "reminder").length >= MAX_TASKS) {
    return hint(`Not scheduled: ${siteLabel(ctx.siteUrl)} already has ${MAX_TASKS} scheduled tasks.`, HREF, "Nothing was saved. The user can delete some in Settings → Schedules & reminders (or ask you to cancel one) first.");
  }

  const answer = await askApproval(ctx, {
    title: `Schedule this for ${siteLabel(ctx.siteUrl)}?`,
    detail: "Free: no DataForSEO, AI model or other paid step runs — a scheduled run cannot ask first. It runs only while RanknestAI is open.",
    preview: {
      title: "Schedule",
      markdown: [
        `**${line}**`,
        "",
        `- First run: ${whenLabel(first)}`,
        "- A run missed while RanknestAI was closed runs once at the next launch.",
        "- You get a notification when it finishes.",
        `- Pause or delete it any time in ${PLACE}.`,
      ].join("\n"),
    },
    approveLabel: "Schedule",
    allowRevise: false,
    editable: false,
  });
  if (isToolResult(answer)) return answer;
  if (ctx.signal?.aborted) return stopped();

  const saved = await svc.scheduleCreate({ property: ctx.siteUrl, scope, kind, params, cadence, createdBy: "chat", nextRun: first });
  if (!saved) return NO_DB();
  artifact(ctx, { id: `schedule:${saved.id}`, kind: "link", title: `Scheduled — ${describeCadence(cadence)}`, href: HREF, preview: { excerpt: clean(line, 240) } });
  return fit({
    headline: `Scheduled: ${clean(line, 240)}`,
    note: `Saved as #${saved.seq}. First run ${whenLabel(first)}, on the user's local clock. It runs only while RanknestAI is open (a run missed while it was closed runs once at the next launch), spends nothing, and the user gets a notification when each run finishes. They can pause or delete it in ${PLACE}. Tell the user in one line.`,
    link: { href: HREF, label: "Open Schedules" },
  });
}

/* ───────────────────────────── schedule_list ───────────────────────────── */

export const scheduleListParams: ToolParameterSchema = { type: "object", properties: {} };

export async function scheduleList(_args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const scope = scopeOf(ctx);
  const rows = await services().scheduleList({ scope });
  if (!rows) return NO_DB();
  // Reminders that already went off are history, not plans.
  const shown = rows.filter((s) => s.kind !== "reminder" || s.enabled);
  const whose = `Only ${brainName(scope)}'s schedules are listed (this chat's property); ${PLACE} shows every property's.`;
  if (!shown.length) {
    return fit({
      headline: `Nothing scheduled for ${brainName(scope)}`,
      note: `${whose} There are no scheduled tasks or pending reminders. Free tasks can be scheduled with schedule_task (${FREE_KINDS}); reminders with remind_me.`,
      link: { href: HREF, label: "Open Schedules" },
    });
  }
  const tasks = shown.filter((s) => s.kind !== "reminder");
  const reminders = shown.filter((s) => s.kind === "reminder");
  const body = asData("SCHEDULES — this property's scheduled tasks and pending reminders", shown.map(listLine).join("\n"), 2600);
  return fit({
    headline: `${tasks.length} scheduled task${tasks.length === 1 ? "" : "s"} and ${reminders.length} pending reminder${reminders.length === 1 ? "" : "s"} for ${brainName(scope)}`,
    table: {
      columns: ["#", "What", "Next run", "Last result"],
      rows: shown.slice(0, 10).map((s) => [
        `#${s.seq}`,
        clean(scheduleLine(s), 70),
        s.enabled ? whenLabel(s.nextRun) : s.kind === "reminder" ? "Done" : "Paused",
        s.lastResult ? `${statusWord[s.lastResult.status] ?? s.lastResult.status}: ${clean(s.lastResult.summary, 50)}` : "",
      ]),
    },
    note: `${whose} Use the #ids with schedule_update or schedule_cancel.\n${body}`,
    link: { href: HREF, label: "Open Schedules" },
  });
}

/* ───────────────────────────── schedule_update ───────────────────────────── */

export const scheduleUpdateParams: ToolParameterSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The schedule's #number (from schedule_list), e.g. #3." },
    enabled: { type: "boolean", description: "false pauses it, true resumes it (the next run is worked out from now)." },
    cadence: { type: "string", description: "New cadence: daily, weekly, monthly or once." },
    weekday: { type: "string", description: "weekly: monday … sunday." },
    day_of_month: { type: "number", description: "monthly: 1–31." },
    date: { type: "string", description: "once (and reminders): YYYY-MM-DD, tomorrow or a weekday." },
    time: { type: "string", description: "New local time, HH:MM." },
    max_pages: { type: "number", description: "audit / llms_refresh: a new page cap." },
  },
  required: ["id"],
};

export async function scheduleUpdate(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const s = await ownSchedule(args.id, ctx);
  if (!s) return notFound(args.id, ctx);
  const given = (k: string) => args[k] !== undefined && args[k] !== null && args[k] !== "";
  const whenChange = ["cadence", "weekday", "day_of_month", "date", "time"].some(given);
  // A reminder given a new time is a reminder again, even one that already went off.
  const enabled = given("enabled") ? bool(args.enabled, s.enabled) : s.kind === "reminder" && whenChange ? true : undefined;
  if (s.kind === "reminder" && (given("cadence") || given("weekday") || given("day_of_month"))) {
    return hint("Nothing was changed: a reminder goes off once — change its date or time, or cancel it.", HREF);
  }
  let cadence: Cadence | null = null;
  if (whenChange) {
    const c = cadenceFrom(args, s.cadence);
    if (typeof c === "string") return hint(`Nothing was changed: ${c}.`, HREF);
    cadence = c;
  }
  let params: ScheduleParams | null = null;
  if (given("max_pages")) {
    if (s.kind !== "audit" && s.kind !== "llms_refresh") return hint(`Nothing was changed: max_pages applies to audits and llms.txt rebuilds, not to #${s.seq}.`, HREF);
    params = { ...s.params, max_pages: num(args.max_pages, Number(s.params.max_pages ?? 150), 1, s.kind === "audit" ? 5000 : 2000) };
  }
  const resuming = enabled === true && !s.enabled;
  const pausing = enabled === false && s.enabled;
  if (!cadence && !params && !resuming && !pausing) {
    return hint(
      enabled === false ? `#${s.seq} is already paused. Nothing was changed.` : enabled === true ? `#${s.seq} is already on. Nothing was changed.` : "Nothing was changed: say what to change — enabled, cadence, weekday, day_of_month, date, time or max_pages.",
      HREF,
    );
  }
  const finalCadence = cadence ?? s.cadence;
  const willRun = enabled ?? s.enabled;
  const next = (cadence || resuming) && willRun ? nextRunAfter(finalCadence, now()) : undefined;
  if (next === null) return hint(`Nothing was changed: ${describeCadence(finalCadence)} has already passed.`, HREF, "Ask for a time that is still to come.");

  const before = scheduleLine(s);
  const after = scheduleLine({ ...s, cadence: finalCadence, params: params ?? s.params });
  const oneLiners = [
    pausing ? `Pause #${s.seq}: ${before}` : "",
    resuming && !(s.kind === "reminder" && cadence) ? `Resume #${s.seq}: ${after}${next ? ` (next run ${whenLabel(next)})` : ""}` : "",
    cadence ? `When: ${s.kind === "reminder" ? whenLabel(s.nextRun) : describeCadence(s.cadence)} → ${s.kind === "reminder" ? whenLabel(next ?? null) : describeCadence(cadence)}` : "",
    params ? `Pages: up to ${s.params.max_pages ?? "—"} → up to ${params.max_pages}` : "",
  ].filter(Boolean);
  const answer = await askApproval(ctx, {
    title: oneLiners.length === 1 ? `${clean(oneLiners[0], 160)}?` : `Change schedule #${s.seq}?`,
    detail: `${clean(before, 200)}${s.kind === "reminder" ? "" : " — still free, still only while RanknestAI is open."}`,
    preview: { title: "Schedule", markdown: oneLiners.map((l) => `- ${l}`).join("\n") },
    approveLabel: pausing && oneLiners.length === 1 ? "Pause" : resuming && oneLiners.length === 1 ? "Resume" : "Change",
    allowRevise: false,
    editable: false,
  });
  if (isToolResult(answer)) return answer;
  if (ctx.signal?.aborted) return stopped();

  const saved = await svc.scheduleUpdate(s.id, {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(cadence ? { cadence } : {}),
    ...(params ? { params } : {}),
    ...(next !== undefined ? { nextRun: next } : {}),
  });
  if (!saved) return NO_DB();
  const changes = [pausing ? "paused" : "", resuming ? "resumed" : "", cadence ? `now ${s.kind === "reminder" ? whenLabel(saved.nextRun) : describeCadence(cadence)}` : "", params ? `up to ${params.max_pages} pages` : ""].filter(Boolean).join(", ");
  return fit({
    headline: `Schedule #${s.seq}: ${changes}`,
    note: `Saved: ${clean(scheduleLine(saved), 240)}. ${saved.enabled ? `Next run ${whenLabel(saved.nextRun)}.` : `Paused; it resumes when the user switches it back on (here or in ${PLACE}).`} Tell the user in one line.`,
    link: { href: HREF, label: "Open Schedules" },
  });
}

/* ───────────────────────────── schedule_cancel ───────────────────────────── */

export const scheduleCancelParams: ToolParameterSchema = {
  type: "object",
  properties: { id: { type: "string", description: "The schedule's #number (from schedule_list), e.g. #3." } },
  required: ["id"],
};

export async function scheduleCancel(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const s = await ownSchedule(args.id, ctx);
  if (!s) return notFound(args.id, ctx);
  const reminder = s.kind === "reminder";
  const answer = await askApproval(ctx, {
    title: reminder ? `Cancel the reminder for ${whenLabel(s.nextRun ?? s.lastRun)}?` : `Delete schedule #${s.seq}?`,
    detail: reminder
      ? "Only the notification is cancelled; the note stays on the Planner."
      : "Only the schedule goes: what its earlier runs made (audit runs, crawls, backups, reports) is kept.",
    preview: { title: "Schedule", markdown: `- #${s.seq} ${clean(scheduleLine(s), 300)}` },
    approveLabel: reminder ? "Cancel reminder" : "Delete schedule",
    allowRevise: false,
    editable: false,
  });
  if (isToolResult(answer)) return answer;
  if (ctx.signal?.aborted) return stopped();
  const gone = await svc.scheduleDelete([s.id]);
  if (!gone) return NO_DB();
  if (!gone.length) return hint(`#${s.seq} was already gone. Nothing else was changed.`, HREF);
  return fit({
    headline: reminder ? `Cancelled the reminder #${s.seq}` : `Deleted schedule #${s.seq}`,
    note: `Removed: ${clean(scheduleLine(s), 240)}. ${reminder ? "The planner note itself is kept." : "Nothing its earlier runs made was touched."} Tell the user in one line.`,
    link: { href: HREF, label: "Open Schedules" },
  });
}

/* ───────────────────────────── remind_me ───────────────────────────── */

export const remindMeParams: ToolParameterSchema = {
  type: "object",
  properties: {
    when: { type: "string", description: "HH:MM or 9am (today, or tomorrow once past), 'tomorrow 9am', 'Friday 15:00', 'in 30 minutes', or an ISO time — the user's local clock." },
    text: { type: "string", description: "What to remind the user about, in a line or two." },
    day: { type: "string", description: "Optional day for a bare time: YYYY-MM-DD, tomorrow or a weekday." },
  },
  required: ["when", "text"],
};

export async function remindMe(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const text = str(args.text, args.what, args.message, args.note)
    .replace(/\r\n?/g, "\n")
    .slice(0, 2000);
  if (!text) return hint("Nothing was set: what should the reminder say? Pass text.", "/dashboard/planner");
  const at = new Date(now());
  const dayArg = str(args.day, args.date);
  const day = dayArg ? resolveDay(dayArg, at) : null;
  if (dayArg && !day) return hint(`Nothing was set: "${clean(dayArg, 30)}" is not a day I can read — give YYYY-MM-DD, tomorrow or a weekday.`, "/dashboard/planner");
  const when = parseWhen(args.when ?? args.time ?? args.at, { now: at, day, roll: true, resolveDay, parseTime });
  if ("error" in when) return hint(`Nothing was set: ${when.error}.`, "/dashboard/planner");
  if (when.at.getTime() < at.getTime() - 60_000) return hint(`Nothing was set: ${whenLabel(when.at)} has already passed.`, "/dashboard/planner", "Ask the user for a time still to come.");
  if (when.at.getTime() - at.getTime() > MAX_AHEAD_MS) return hint("Nothing was set: that is more than two years away.", "/dashboard/planner");

  // planner_add's own path: the note on its day at its time, the reminder linked to it, the outside-text card if any.
  const out = { reminders: [] as { itemId: string; at: number }[] };
  const res = await plannerAdd({ notes: [{ day: localKey(when.at), markdown: text, time: localClock(when.at), remind_at: when.at.toISOString() }] }, ctx, out);
  const set = out.reminders[0];
  if (!set) return res;
  return fit({
    headline: `Reminder set for ${whenLabel(set.at)}: “${clean(text, 80)}”`,
    note: fitLines(
      [
        `Saved as a note on the user's Planner [${set.itemId}] (${whenLabel(set.at)}) with a reminder linked to it.`,
        "At that time the user gets an in-app notification (and a system notification if they allowed them) — while RanknestAI is open; if it is closed then, at the next launch.",
        `The note can be changed or moved with planner_update; the reminder is also listed in ${PLACE}, where it can be cancelled (or with schedule_cancel).`,
        "Tell the user in one line.",
      ],
      1200,
    ),
    ...(res.summary.link ? { link: res.summary.link } : {}),
  });
}

export const scheduleTools: ToolDefinition[] = [
  define("schedule_task", scheduleTaskParams, scheduleTask),
  define("schedule_list", scheduleListParams, scheduleList),
  define("schedule_update", scheduleUpdateParams, scheduleUpdate),
  define("schedule_cancel", scheduleCancelParams, scheduleCancel),
  define("remind_me", remindMeParams, remindMe),
];
