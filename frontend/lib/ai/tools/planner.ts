/**
 * The "planner" tool family — Planner notes, checklists and documents on dates. Catalog entries: ./meta/planner.ts; services: ./svc/planner.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * "Add a note for Friday" used to land in the Brain (brain_remember was the only note tool). These
 * write the Planner itself, through the same store the board's routes use:
 *  - planner_add puts notes (text, a checklist, a time, a colour) and AI Flow documents on DAY
 *    pages, in the first free slots — the dock's quick note, many at once. Days are read as the
 *    user's local calendar (the server runs on their machine), so "Friday" near midnight is the
 *    Friday they mean. It needs no card: the user asked, and a note is easy to move or delete —
 *    unless the answer has already read text the user did not write (ToolContext.turn, the
 *    brain_remember rule), when the notes could be a page's words, so they approve them first on
 *    an editable card. A retried call returns the notes it already made instead of copies.
 *  - planner_list reads a range of days, framed as data.
 *  - planner_update ticks, unticks and marks done at once (the user asked; a click undoes it);
 *    a text, time or colour change and a move are shown on an approval card first.
 *  - planner_remove deletes, always after an approval card.
 *
 * Chat sees and changes ONLY the items of its own property's Brain (brainScopeOf of the property an
 * item was made under === ctx.scope), like the Brain itself; another property's item is "not
 * found". The planner page still shows every property's items.
 *
 * Every write tells the Brain (recordPlanner, as the board's own saves do) and the open board
 * (an artifact carrying `planner`, which ChatRunProvider turns into the board's live events), so
 * a board left open in another part of the window neither misses the change nor saves a stale
 * copy over it. Results carry no `raw`: the planner is recorded by recordPlanner, not as a tool
 * call.
 *
 * Server-only.
 */

import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import { checklistMarkdown, findTask, noteTasks, setTaskLine } from "@/lib/planner/markdown";
import { PLANNER_LIMITS, UNTITLED_DOCUMENT, clipText, isTime, isUuid, jsonbSafe, newDocumentNode, type PlannerListItem } from "@/lib/planner/store";
import {
  NOTE_COLORS,
  addDays,
  dayKey,
  isNoteColor,
  noteTitle,
  pageFor,
  parseDay,
  plannerHref,
  weekStart,
  type NoteColor,
  type PlannerItemRecord,
} from "@/lib/planner/types";
import { whenLabel } from "@/lib/schedule/types";
import { parseWhen } from "@/lib/schedule/when";
import { artifact, asData, askApproval, bool, clean, define, fitLines, hint, isToolResult, list, scopeOf, stopped, str, NOTE_MAX } from "./kit";
import { services } from "./services";
import type { ToolArgs, ToolContext, ToolDefinition, ToolParameterSchema, ToolResult, ToolSummary } from "./types";

const HREF = "/dashboard/planner";
/** Notes per planner_add call, and ids per planner_remove call. */
const MAX_NOTES = 20;
const MAX_IDS = 20;
/** Checklist items one note may be given. */
const MAX_CHECKLIST = 50;
/** A retried planner_add within this long returns the note it already made. */
const DEDUPE_SECONDS = 120;
/** A note chat writes: well under the planner's 100 KB, and what an approval card can show. */
const NOTE_CHARS = 8000;
/** The route cuts each tool message at 4,000 characters of JSON; stay under it with room to spare. */
const RESULT_MAX = 3800;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const NO_DB = (): ToolResult =>
  hint("The planner's database isn't available right now, so nothing was changed.", HREF, "Say so in one line; the user can try again in a moment.");

/* ───────────────────────────── dates ───────────────────────────── */

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The user's local today at midnight (services().plannerToday, so tests can set the clock). */
const localToday = (): Date => {
  const now = services().plannerToday();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

/**
 * A day the model wrote, as "YYYY-MM-DD" of the user's local calendar, or null: a date
 * ("2026-10-16", also with a time after it), today / tomorrow / yesterday / the day after tomorrow,
 * "in 3 days" / "in 2 weeks", or a weekday. A bare weekday ("Friday", "this Friday", "on Fri") is
 * the next one from today, today included; "next Friday" is the Friday of next week (weeks start
 * on Monday, as the planner's do).
 */
export function resolveDay(value: unknown, today: Date): string | null {
  const text = String(value ?? "")
    .toLowerCase()
    .replace(/[.,!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[t ].*)?$/.exec(text);
  if (iso) return parseDay(iso[1]) ? iso[1] : null;
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (text === "today" || text === "tonight") return dayKey(base);
  if (text === "tomorrow") return dayKey(addDays(base, 1));
  if (text === "yesterday") return dayKey(addDays(base, -1));
  if (text === "the day after tomorrow" || text === "day after tomorrow") return dayKey(addDays(base, 2));
  const inN = /^in (\d{1,3}) (day|days|week|weeks)$/.exec(text);
  if (inN) return dayKey(addDays(base, Number(inN[1]) * (inN[2].startsWith("week") ? 7 : 1)));
  const wd = /^(?:(this|next|coming|on|this coming) )?([a-z]{3,9})$/.exec(text);
  if (wd) {
    const index = WEEKDAYS.findIndex((name) => name.startsWith(wd[2]));
    if (index < 0) return null;
    if (wd[1] === "next") {
      // Monday-based: Monday is 0 … Sunday is 6.
      const offset = (index + 6) % 7;
      return dayKey(addDays(weekStart(base), 7 + offset));
    }
    return dayKey(addDays(base, (index - base.getDay() + 7) % 7));
  }
  return null;
}

// Spelled out rather than toLocaleDateString: ICU versions differ on the comma after the weekday.
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Fri 16 Oct" — how results and cards name a day. */
const shortDay = (day: string): string => {
  const d = parseDay(day);
  return d ? `${DOW[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}` : day;
};

/** "Fri 16 Oct 2026" — for the model, which must never guess the year. */
const longDay = (day: string): string => {
  const d = parseDay(day);
  return d ? `${shortDay(day)} ${d.getFullYear()}` : day;
};

/** "9:30", "09:30", "9am", "2:15 pm", "14.00" → "HH:MM"; "" / "none" / null → null (no time); anything else → undefined. */
export function parseTime(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  const text = String(value).toLowerCase().replace(/\s+/g, "").trim();
  if (!text || text === "none" || text === "no" || text === "clear" || text === "null") return null;
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)?$/.exec(text);
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = Number(m[2] ?? "0");
  if (m[3]) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (m[3] === "pm" ? 12 : 0);
  } else if (m[2] === undefined) {
    return undefined;
  }
  const out = `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  return isTime(out) ? out : undefined;
}

const COLOR_WORDS: Record<string, NoteColor> = { plain: "white", none: "white", default: "yellow", violet: "purple", red: "pink" };

/** A note colour by its name or label ("blue", "Plain"), or null. */
const colorOf = (value: unknown): NoteColor | null => {
  const text = String(value ?? "").toLowerCase().trim();
  if (isNoteColor(text)) return text;
  return COLOR_WORDS[text] ?? null;
};

const COLORS_LIST = Object.keys(NOTE_COLORS).join(", ");

/* ───────────────────────────── whose items ───────────────────────────── */

/**
 * The property a new item is filed under: the chat's own, spelled as the board would stamp it (the
 * raw Search Console site), so it belongs to this chat's Brain and nobody else's. None for General.
 */
function propertyOf(ctx: ToolContext): string | null {
  const scope = scopeOf(ctx);
  if (!scope) return null;
  for (const p of [ctx.siteUrl, ctx.property]) if (p && brainScopeOf(p) === scope) return p;
  return scope;
}

const brainName = (scope: string): string => (scope ? scopeLabel(scope) : "General");

/** An item of this chat's Brain, or null (not found, a connector, or another property's). */
async function ownItem(id: string, ctx: ToolContext) {
  const item = await services().plannerItem(id);
  if (!item || item.kind === "edge" || brainScopeOf(item.property) !== scopeOf(ctx)) return null;
  return item;
}

const nodeData = (item: { data: Obj }): Obj => (isObj(item.data.data) ? item.data.data : {});
const itemDay = (item: { page: string; day: string | null }): string | null => (item.page.startsWith("day:") ? item.page.slice(4) : item.day);

/** What an item is called in a result or on a card: a note's first line, a card's title. */
function itemName(item: { kind: string; data: Obj }): string {
  const d = nodeData(item);
  if (item.kind === "doc") return clean(typeof d.title === "string" && d.title.trim() ? d.title : UNTITLED_DOCUMENT, 80);
  const text = item.kind === "note" ? d.markdown : d.text;
  return clean(noteTitle(typeof text === "string" ? text : "") || (item.kind === "note" ? "Empty note" : "(empty)"), 80);
}

const KIND_WORD: Record<string, string> = { note: "note", doc: "document card", sticky: "sticky note", text: "text box" };

const notFound = (id: string, ctx: ToolContext): ToolResult =>
  hint(
    `There is no Planner item "${clean(id, 40)}" in ${brainName(scopeOf(ctx))}'s planner.`,
    HREF,
    "Use planner_list to find the item's id (ids look like n_k3x9…). Only this chat's property's items can be read or changed from here.",
  );

const lockedHint = (name: string, day: string | null): ToolResult =>
  hint(
    `"${name}" is locked on the Planner, so it was not changed.`,
    day ? plannerHref("day", day) : HREF,
    "Locked items can only be changed on the planner page itself: the user unlocks it there first. Say so in one line.",
  );

/** Fit a result into the tool message whole: table rows go first, then the note is clipped. */
function fit(summary: ToolSummary): ToolResult {
  const out: ToolSummary = { ...summary, ...(summary.table ? { table: { ...summary.table, rows: [...summary.table.rows] } } : {}) };
  while (JSON.stringify(out).length > RESULT_MAX && out.table?.rows.length) out.table.rows.pop();
  if (out.table && !out.table.rows.length) delete out.table;
  const over = JSON.stringify(out).length - RESULT_MAX;
  if (over > 0 && out.note) out.note = `${clipText(out.note, Math.max(200, out.note.length - over - 20))}…`;
  return { summary: out };
}

/** Tell the open board and the Brain what changed (the board through the run's artifact event). */
function announce(
  ctx: ToolContext,
  a: { id: string; title: string; href: string; excerpt?: string; pages: string[]; added?: string[] },
): void {
  const svc = services();
  for (const page of new Set(a.pages)) svc.plannerRecordPage(page);
  artifact(
    ctx,
    {
      id: a.id,
      kind: "link",
      title: a.title,
      href: a.href,
      ...(a.excerpt ? { preview: { excerpt: clean(a.excerpt, 240) } } : {}),
      planner: { pages: [...new Set(a.pages)], ...(a.added?.length ? { added: a.added } : {}) },
    },
    { update: true },
  );
}

/* ───────────────────────────── planner_add ───────────────────────────── */

const NOTE_FIELDS = {
  day: { type: "string", description: "YYYY-MM-DD, today, tomorrow, or a weekday (Friday, next Monday) — the user's local calendar." },
  markdown: { type: "string", description: "The note's text (markdown). Optional when checklist is given." },
  checklist: { type: "array", items: { type: "string" }, description: "Checklist items, one per entry: written as '- [ ] item' lines." },
  time: { type: "string", description: "Optional time on that day, HH:MM (24-hour)." },
  color: { type: "string", enum: Object.keys(NOTE_COLORS), description: "Optional note colour. Default yellow." },
  title: { type: "string", description: "Optional first line, in bold." },
  remind_at: { type: "string", description: "Optional reminder (an in-app notification): HH:MM on the note's day, 'in 2 hours', or an ISO time." },
} as const;

/**
 * A reminder's moment for a note on `day` (lib/schedule): "HH:MM" on that day, "in 2 hours",
 * an ISO time. Null when none was asked for; a string says why it cannot be set.
 */
function reminderFor(value: unknown, day: string | null): number | null | string {
  if (value === undefined || value === null || value === "") return null;
  const when = parseWhen(value, { now: new Date(services().now()), day, roll: false, resolveDay, parseTime });
  if ("error" in when) return when.error;
  if (when.at.getTime() < services().now() - 60_000) return `the reminder time ${whenLabel(when.at)} has already passed`;
  return when.at.getTime();
}

/** Each placed note's reminder, made once: a retried call finds the one it already set. */
async function setReminders(
  ctx: ToolContext,
  property: string | null,
  notes: { itemId: string; at: number | null; text: string }[],
  out?: { reminders: { itemId: string; at: number }[] },
): Promise<Map<string, number>> {
  const svc = services();
  const set = new Map<string, number>();
  for (const n of notes) {
    if (n.at === null) continue;
    const existing = (await svc.scheduleRemindersForItem(n.itemId)) ?? [];
    const same = existing.find((r) => r.nextRun && Date.parse(r.nextRun) === n.at);
    const made = same ?? (await svc.scheduleAddReminder({ property: property ?? "", scope: scopeOf(ctx), at: new Date(n.at), text: n.text, itemId: n.itemId }));
    if (!made) continue;
    set.set(n.itemId, n.at);
    out?.reminders.push({ itemId: n.itemId, at: n.at });
  }
  return set;
}

export const plannerAddParams: ToolParameterSchema = {
  type: "object",
  properties: {
    notes: {
      type: "array",
      description: `Up to ${MAX_NOTES} notes, each {day, markdown and/or checklist, time?, color?, title?}. One call for a whole plan.`,
      items: { type: "object", properties: NOTE_FIELDS, required: ["day"] },
    },
    doc: {
      type: "object",
      description: "Optional: an AI Flow document on a day — {day, title} makes a new one, {day, flow} puts an existing one there (its id or #number).",
      properties: {
        day: NOTE_FIELDS.day,
        title: { type: "string", description: "Title of a new document." },
        flow: { type: "string", description: "An existing AI Flow document: its id, or its #number." },
      },
      required: ["day"],
    },
  },
};

interface NoteDraft {
  day: string;
  markdown: string;
  time: string | null;
  color: NoteColor;
  /** A reminder's moment (ms), or none. */
  remindAt?: number | null;
}

interface DocDraft {
  day: string;
  /** A new document's title, or null for an existing flow. */
  title: string | null;
  /** An existing flow, by id or #seq. */
  flow: string | null;
}

/** Models send the list as an array, sometimes as JSON text, sometimes one note's fields at the top. */
function noteArgs(args: ToolArgs): Obj[] {
  let raw: unknown = args.notes;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  if (isObj(raw)) raw = [raw];
  if (Array.isArray(raw)) return raw.filter(isObj);
  if (args.day !== undefined && (args.markdown !== undefined || args.checklist !== undefined || args.title !== undefined)) return [args as Obj];
  return [];
}

/** A note's markdown from its fields: a bold title line, the text, then the checklist. */
function noteMarkdown(n: Obj): string {
  const title = str(n.title).replace(/\s+/g, " ").replace(/\*/g, "").slice(0, 200);
  const body = typeof n.markdown === "string" ? n.markdown : typeof n.text === "string" ? n.text : "";
  const items = list(n.checklist ?? n.items ?? n.tasks, MAX_CHECKLIST).map((item) => item.replace(/^[-*+]\s+(\[[ xX]\]\s*)?/, ""));
  const parts = [title ? `**${title}**` : "", body.replace(/\r\n?/g, "\n").trim(), checklistMarkdown(items)].filter(Boolean);
  return clipText(jsonbSafe(parts.join("\n\n")) as string, NOTE_CHARS).trim();
}

/** Each note checked, or the first thing wrong with each one that is not right. */
function draftNotes(raw: Obj[], today: Date): { drafts: NoteDraft[]; problems: string[] } {
  const drafts: NoteDraft[] = [];
  const problems: string[] = [];
  raw.forEach((n, i) => {
    const label = raw.length > 1 ? `note ${i + 1}` : "the note";
    const day = resolveDay(n.day ?? n.date, today);
    if (!day) {
      problems.push(`${label}: "${clean(n.day ?? n.date ?? "", 40)}" is not a day I can read — give YYYY-MM-DD, today, tomorrow or a weekday`);
      return;
    }
    const markdown = noteMarkdown(n);
    if (!markdown) {
      problems.push(`${label}: it has no text or checklist`);
      return;
    }
    if (Buffer.byteLength(markdown, "utf8") > PLANNER_LIMITS.noteBytes) {
      problems.push(`${label}: it is too long for one note`);
      return;
    }
    const time = parseTime(n.time);
    if (time === undefined) {
      problems.push(`${label}: "${clean(n.time, 20)}" is not a time — use HH:MM`);
      return;
    }
    const remindAt = reminderFor(n.remind_at ?? n.remindAt ?? n.reminder, day);
    if (typeof remindAt === "string") {
      problems.push(`${label}: ${remindAt}`);
      return;
    }
    drafts.push({ day, markdown, time, color: colorOf(n.color) ?? "yellow", ...(remindAt !== null ? { remindAt } : {}) });
  });
  return { drafts, problems };
}

/* The editable approval card for several notes: one "### YYYY-MM-DD (Fri) · 09:30 · blue" line
 * starts each note, so what the user edits can be read back note by note. */

const DOC_MARK = "document";
const HEAD_RE = /^###\s+(\d{4}-\d{2}-\d{2})(?:\s*\([^)]*\))?((?:\s*·\s*[^·]+)*)\s*$/;

const weekdayOf = (day: string): string => {
  const d = parseDay(day);
  return d ? DOW[d.getDay()] : "";
};

/** A note's reminder as a heading tag: "remind 09:00" on its own day, else "remind 2026-10-15 18:00". */
function remindTag(n: NoteDraft): string {
  if (!n.remindAt) return "";
  const at = new Date(n.remindAt);
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return ` · remind ${dayKey(at) === n.day ? clock : `${dayKey(at)} ${clock}`}`;
}

function previewOf(drafts: NoteDraft[], doc: DocDraft | null, docName: string): string {
  const blocks = drafts.map(
    (n) => `### ${n.day} (${weekdayOf(n.day)})${n.time ? ` · ${n.time}` : ""}${n.color !== "yellow" ? ` · ${n.color}` : ""}${remindTag(n)}\n\n${n.markdown}`,
  );
  if (doc) blocks.push(`### ${doc.day} (${weekdayOf(doc.day)}) · ${DOC_MARK}\n\n${docName}`);
  return blocks.join("\n\n");
}

/** The notes (and whether the document is still wanted) as the user left them on the card, or a reason it can't be read. */
function readPreview(text: string, doc: DocDraft | null): { drafts: NoteDraft[]; keepDoc: boolean } | { error: string } {
  const drafts: NoteDraft[] = [];
  let keepDoc = false;
  let current: { day: string; time: string | null; color: NoteColor; doc: boolean; remindAt: number | null; body: string[] } | null = null;
  const close = () => {
    if (!current) return;
    if (current.doc) keepDoc = !!doc;
    else {
      const markdown = clipText(jsonbSafe(current.body.join("\n").trim()) as string, NOTE_CHARS).trim();
      if (markdown) drafts.push({ day: current.day, time: current.time, color: current.color, markdown, ...(current.remindAt ? { remindAt: current.remindAt } : {}) });
    }
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const head = HEAD_RE.exec(line.trim());
    if (head && parseDay(head[1])) {
      close();
      const tags = head[2].split("·").map((t) => t.trim()).filter(Boolean);
      const time = tags.map((t) => parseTime(t)).find((t): t is string => typeof t === "string") ?? null;
      const color = tags.map(colorOf).find((c): c is NoteColor => !!c) ?? "yellow";
      // A reminder the user left on the card (or moved): unreadable or past, it is dropped.
      const remind = tags.find((t) => /^remind\s/i.test(t));
      const remindAt = remind ? reminderFor(remind.replace(/^remind\s+/i, ""), head[1]) : null;
      current = { day: head[1], time, color, doc: tags.some((t) => t.toLowerCase() === DOC_MARK), remindAt: typeof remindAt === "number" ? remindAt : null, body: [] };
      continue;
    }
    if (!current) {
      if (line.trim()) return { error: "the text before the first '### YYYY-MM-DD' line belongs to no day" };
      continue;
    }
    current.body.push(line);
  }
  close();
  if (!drafts.length && !keepDoc) return { error: "no note was left on the card" };
  return { drafts, keepDoc };
}

/** An existing AI Flow document of this chat's Brain, by its id or #number, with the node its card shows. */
async function findFlowDoc(ref: string, ctx: ToolContext) {
  const svc = services();
  const seq = /^#?\s*(\d{1,9})$/.exec(ref.trim());
  const flow = isUuid(ref.trim()) ? await svc.plannerFlowById(ref.trim()) : seq ? await svc.plannerFlowBySeq(Number(seq[1])) : null;
  if (!flow || brainScopeOf(flow.property) !== scopeOf(ctx)) return null;
  const node = flow.nodes.find((n) => isObj(n) && (n.type === "content" || (isObj(n.data) && n.data.kind === "content")));
  if (!node || typeof node.id !== "string") return { flow, node: null };
  const data = isObj(node.data) ? node.data : {};
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : flow.name || UNTITLED_DOCUMENT;
  return { flow, node: { id: node.id, title } };
}

/** `out` (remind_me, lib/ai/tools/schedule.ts) collects the reminders this call set. */
export async function plannerAdd(args: ToolArgs, ctx: ToolContext, out?: { reminders: { itemId: string; at: number }[] }): Promise<ToolResult> {
  const svc = services();
  const today = localToday();
  const raw = noteArgs(args);
  const docArg = isObj(args.doc) ? args.doc : null;
  if (!raw.length && !docArg) {
    return hint("Nothing was added: give notes (each with a day and text or a checklist) or a doc.", HREF);
  }
  if (raw.length > MAX_NOTES) {
    return hint(`Nothing was added: at most ${MAX_NOTES} notes go in one call (this one had ${raw.length}).`, HREF, "Split the plan into several calls.");
  }
  const parsed = draftNotes(raw, today);
  const problems = parsed.problems;
  let drafts = parsed.drafts;

  let doc: DocDraft | null = null;
  if (docArg) {
    const day = resolveDay(docArg.day ?? docArg.date, today);
    const flow = str(docArg.flow, docArg.flowId, docArg.seq);
    const title = str(docArg.title).replace(/\s+/g, " ").slice(0, 200);
    if (!day) problems.push(`the doc: "${clean(docArg.day ?? "", 40)}" is not a day I can read`);
    else doc = { day, title: flow ? null : title || UNTITLED_DOCUMENT, flow: flow || null };
  }
  if (problems.length) {
    return hint(
      `Nothing was added: ${problems[0]}.`,
      HREF,
      `Fix ${problems.length === 1 ? "it" : "these"} and call planner_add again with every note:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
  }

  // An existing document is looked up first: a wrong id must not cost the user a card.
  let existing: Awaited<ReturnType<typeof findFlowDoc>> = null;
  if (doc?.flow) {
    existing = await findFlowDoc(doc.flow, ctx);
    if (!existing) {
      return hint(
        `Nothing was added: there is no AI Flow document "${clean(doc.flow, 40)}" in ${brainName(scopeOf(ctx))}.`,
        "/flow",
        "Give its #number as AI Flow shows it, or a title to make a new document instead.",
      );
    }
    if (!existing.node) return hint(`Nothing was added: AI Flow #${existing.flow.seq} has no document in it to put on the planner.`, `/flow/${existing.flow.seq}`);
  }
  const docName = doc ? (existing?.node ? `AI Flow #${existing.flow.seq}: ${existing.node.title}` : `New AI Flow document: ${doc.title}`) : "";

  if (ctx.turn?.outside()) {
    // A page, a search result or a report may have put these words in the model's mouth: the
    // user sees every note (editable) before any of it is written. No card, no notes.
    const single = drafts.length === 1 && !doc;
    const one = drafts[0];
    const answer = await askApproval(ctx, {
      title: single
        ? `Add this note to ${shortDay(one.day)}${one.time ? ` at ${one.time}` : ""}?`
        : `Add ${drafts.length ? `${drafts.length} note${drafts.length === 1 ? "" : "s"}` : ""}${drafts.length && doc ? " and " : ""}${doc ? "a document" : ""} to the Planner?`,
      detail:
        "This answer read text you did not write (a page, search results or a report). Add it only if it is what you want on your planner." +
        (single && one.remindAt ? ` It also sets a reminder (a notification) for ${whenLabel(one.remindAt)}.` : "") +
        (single ? "" : " Each note starts with its '### date' line (a 'remind' tag there sets a reminder); edit the text, or delete a note's lines to leave it out."),
      preview: { title: "Planner", markdown: single ? one.markdown : previewOf(drafts, doc, docName) },
      approveLabel: "Add to Planner",
      allowRevise: false,
      editable: true,
    });
    if (isToolResult(answer)) return answer;
    if (answer.edited) {
      if (single) {
        const markdown = clipText(jsonbSafe(answer.edited) as string, NOTE_CHARS).trim();
        drafts = [{ ...one, markdown }];
      } else {
        const read = readPreview(answer.edited, doc);
        if ("error" in read) {
          return hint(`Nothing was added: ${read.error}.`, HREF, "The user's edit could not be read note by note. Tell them, and offer to try again.");
        }
        drafts = read.drafts;
        if (!read.keepDoc) doc = null;
      }
    }
  }
  if (ctx.signal?.aborted) return stopped();

  const property = propertyOf(ctx);
  const placed = drafts.length ? await svc.plannerAddNotes(drafts, property, { dedupeSeconds: DEDUPE_SECONDS }) : [];
  if (!placed) return NO_DB();
  // Reminders (lib/schedule): once the notes exist, each linked to its note.
  const reminded = await setReminders(
    ctx,
    property,
    placed.map(({ item }, i) => ({ itemId: item.id, at: drafts[i].remindAt ?? null, text: noteTitle(drafts[i].markdown) || "Note" })),
    out,
  );

  // The document: made (or found) only once the notes are in, its card placed only once it exists.
  type DocPlaced = { card: PlannerItemRecord; label: string; existed: boolean };
  const placeDoc = async (want: DocDraft): Promise<DocPlaced> => {
    const onDay = (await svc.plannerItemsByDays([want.day], scopeOf(ctx))) ?? {};
    const docsThere = (onDay[want.day] ?? []).filter((i) => i.kind === "doc");
    const stub = (i: PlannerListItem): PlannerItemRecord => ({ id: i.id, page: i.page, kind: "doc", day: want.day, data: {} });
    if (existing?.node) {
      // By number only: an existing document's title may have come from a page (loop.ts counts
      // planner_add as reading nothing from outside).
      const label = `AI Flow #${existing.flow.seq}`;
      const flowId = existing.flow.id;
      const already = docsThere.find((i) => i.doc?.flowId === flowId);
      if (already) return { card: stub(already), label, existed: true };
      const card = await svc.plannerAddDocCard(want.day, { flowId, seq: existing.flow.seq, nodeId: existing.node.id, title: existing.node.title }, property);
      if (!card) throw new Error("the planner's database isn't available");
      return { card, label, existed: false };
    }
    const title = want.title || UNTITLED_DOCUMENT;
    const retried = docsThere.find((i) => i.doc && i.title === title && Date.now() - Date.parse(i.createdAt ?? "") < DEDUPE_SECONDS * 1000);
    if (retried) return { card: stub(retried), label: `AI Flow #${retried.doc!.seq} "${clean(title, 80)}"`, existed: true };
    const node = newDocumentNode(title);
    const flow = await svc.plannerCreateFlow(property, title, [node]);
    if (!flow) throw new Error("the planner's database isn't available");
    let card: PlannerItemRecord | null = null;
    try {
      card = await svc.plannerAddDocCard(want.day, { flowId: flow.id, seq: flow.seq, nodeId: node.id, title }, property);
    } finally {
      // No card, no document: an AI Flow doc nobody put anywhere is clutter in AI Flow's list.
      if (!card) await svc.plannerDeleteFlow(flow.id).catch(() => undefined);
    }
    if (!card) throw new Error("the planner's database isn't available");
    svc.plannerRecordFlow(flow);
    return { card, label: `AI Flow #${flow.seq} "${clean(title, 80)}"`, existed: false };
  };
  let docPlaced: DocPlaced | null = null;
  let docError = "";
  if (doc) {
    if (ctx.signal?.aborted) return stopped();
    try {
      docPlaced = await placeDoc(doc);
    } catch (err) {
      // With no notes there is nothing to report but the failure; with notes, they are saved and said so.
      if (!placed.length) throw err;
      docError = clean((err as Error)?.message ?? err, 140);
    }
  }
  const docCard = docPlaced?.card ?? null;
  const docLabel = docPlaced?.label ?? "";
  const docExisted = !!docPlaced?.existed;

  // One card per day touched, carrying what this call put there for the open board.
  const byDay = new Map<string, { ids: string[]; names: string[] }>();
  const touch = (day: string, id: string, name: string) => {
    const entry = byDay.get(day) ?? { ids: [], names: [] };
    entry.ids.push(id);
    entry.names.push(name);
    byDay.set(day, entry);
  };
  placed.forEach(({ item }, i) => touch(drafts[i].day, item.id, noteTitle(drafts[i].markdown) || "Note"));
  if (doc && docCard) touch(doc.day, docCard.id, docLabel);
  for (const [day, entry] of byDay) {
    announce(ctx, {
      id: `planner-day:${day}`,
      title: `Planner — ${shortDay(day)}`,
      href: plannerHref("day", day, entry.ids[0]),
      excerpt: entry.names.join(" · "),
      pages: [`day:${day}`],
      added: entry.ids,
    });
  }

  const fresh = placed.filter((p) => !p.existed).length + (docCard && !docExisted ? 1 : 0);
  const repeats = placed.length - placed.filter((p) => !p.existed).length + (docExisted ? 1 : 0);
  const lines = placed.map(({ item, existed }, i) => {
    const n = drafts[i];
    const tasks = noteTasks(n.markdown);
    const remind = reminded.get(item.id);
    return `- [${item.id}] ${longDay(n.day)}${n.time ? ` ${n.time}` : ""} · "${clean(noteTitle(n.markdown) || "Note", 80)}"${n.color !== "yellow" ? ` · ${n.color}` : ""}${tasks.length ? ` · checklist of ${tasks.length}` : ""}${remind ? ` · reminder ${whenLabel(remind)}` : n.remindAt ? " · the reminder could NOT be set (say so)" : ""}${existed ? " · already there (not added twice)" : ""}`;
  });
  if (doc && docCard) lines.push(`- [${docCard.id}] ${longDay(doc.day)} · document card for ${docLabel}${docExisted ? " · already there (not added twice)" : ""}`);
  if (docError) lines.push(`- The document was NOT added (${docError}); the notes above were. Tell the user.`);
  const days = [...byDay.keys()];
  const firstDay = days[0] ?? dayKey(today);
  const firstId = byDay.get(firstDay)?.ids[0];
  const what =
    placed.length === 1 && !docCard
      ? `"${clean(noteTitle(drafts[0].markdown) || "Note", 60)}"`
      : `${placed.length ? `${placed.length} note${placed.length === 1 ? "" : "s"}` : ""}${placed.length && docCard ? " and " : ""}${docCard ? "a document" : ""}`;
  const where = days.length === 1 ? shortDay(days[0]) : `${days.length} days`;
  const headline = !fresh ? `Already on the Planner: ${what} on ${where}` : `Added ${what} to the Planner — ${where}`;
  return fit({
    headline,
    note: fitLines(
      [
        `${fresh ? "Saved on the user's Planner" : "Nothing new was saved — these were already there from a moment ago"}${repeats && fresh ? " (the ones marked 'already there' were not added twice)" : ""}. Each note is on its day's page; the ids work with planner_update and planner_remove.`,
        ...lines,
        "Tell the user where it is in one line; they can open the day from the card under your answer.",
      ],
      NOTE_MAX,
    ),
    link: { href: plannerHref("day", firstDay, firstId), label: "Open Planner" },
  });
}

/* ───────────────────────────── planner_list ───────────────────────────── */

export const plannerListParams: ToolParameterSchema = {
  type: "object",
  properties: {
    from: { type: "string", description: "First day: YYYY-MM-DD, today, tomorrow or a weekday. Default today." },
    to: { type: "string", description: "Last day (inclusive), at most 62 days after from. Default a week from from." },
    detail: { type: "boolean", description: "Also return each note's text (clipped). Default false." },
  },
};

const listLine = (i: PlannerListItem, detail: boolean): string => {
  const bits = [
    i.time ?? "",
    i.kind === "doc" ? `document card "${clean(i.title, 80)}"${i.doc?.seq ? ` (AI Flow #${i.doc.seq})` : ""}` : `${KIND_WORD[i.kind] ?? i.kind} "${clean(i.title, 80)}"`,
    i.color && i.kind === "note" && i.color !== "yellow" ? i.color : "",
    i.tasks.total ? `checklist ${i.tasks.done}/${i.tasks.total} ticked` : "",
    i.done ? "done" : "",
    i.locked ? "locked" : "",
  ].filter(Boolean);
  const head = `- [${i.id}] ${bits.join(" · ")}`;
  if (!detail || i.kind === "doc" || !i.text.trim()) return head;
  const body = clipText(i.text.replace(/\r\n?/g, "\n").trim(), 600)
    .split("\n")
    .map((l) => `    ${l.replace(/</g, "‹").replace(/>/g, "›")}`)
    .join("\n");
  return `${head}\n${body}`;
};

export async function plannerList(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const today = localToday();
  const from = args.from === undefined || args.from === "" ? dayKey(today) : resolveDay(args.from, today);
  if (!from) return hint(`"${clean(args.from, 40)}" is not a day I can read — give YYYY-MM-DD, today, tomorrow or a weekday.`, HREF);
  const fromDate = parseDay(from)!;
  // "to Friday" counts from the first day; "to tomorrow" from today.
  let to = args.to === undefined || args.to === "" ? dayKey(addDays(fromDate, 6)) : resolveDay(args.to, today);
  if (to && to < from && args.to !== undefined) to = resolveDay(args.to, fromDate) ?? to;
  if (!to) return hint(`"${clean(args.to, 40)}" is not a day I can read — give YYYY-MM-DD, today, tomorrow or a weekday.`, HREF);
  if (to < from) return hint(`The range ends (${longDay(to)}) before it starts (${longDay(from)}).`, HREF);
  const days: string[] = [];
  for (let d = fromDate; dayKey(d) <= to; d = addDays(d, 1)) {
    days.push(dayKey(d));
    if (days.length > PLANNER_LIMITS.rangeDays) {
      return hint(`That is more than ${PLANNER_LIMITS.rangeDays} days — read the planner a month or two at a time.`, HREF);
    }
  }
  const detail = bool(args.detail, false);
  const scope = scopeOf(ctx);
  const byDay = await svc.plannerItemsByDays(days, scope);
  if (!byDay) return NO_DB();

  const range = from === to ? longDay(from) : `${longDay(from)} – ${longDay(to)}`;
  const view = days.length === 1 ? "day" : days.length <= 7 && pageFor("week", fromDate).id === pageFor("week", parseDay(to)!).id ? "week" : "month";
  const link = { href: plannerHref(view, from), label: "Open Planner" };
  const filled = days.filter((d) => byDay[d]?.length);
  const whose = `Only ${brainName(scope)}'s planner items are listed (this chat's property); the planner page itself shows every property's.`;
  if (!filled.length) {
    return fit({
      headline: `Nothing on the Planner for ${range}`,
      note: `${whose} Nothing of this property's is planned for ${range}.`,
      link,
    });
  }
  const items = filled.flatMap((d) => byDay[d]);
  const lines: string[] = [];
  for (const day of filled) {
    lines.push(`${longDay(day)} (${day}):`);
    for (const i of byDay[day]) lines.push(listLine(i, detail));
  }
  const body = asData("PLANNER DATA — the user's own notes for this property", lines.join("\n"), NOTE_MAX - whose.length - 120);
  return fit({
    headline: `Planner, ${range}: ${items.length} item${items.length === 1 ? "" : "s"} on ${filled.length} day${filled.length === 1 ? "" : "s"}`,
    table: {
      columns: ["Day", "Time", "Item", "Progress"],
      rows: items.slice(0, 12).map((i) => [
        shortDay(i.day),
        i.time ?? "",
        clean(i.title, 60),
        i.tasks.total ? `${i.tasks.done}/${i.tasks.total}` : i.done ? "Done" : "",
      ]),
    },
    note: `${whose} Use the [ids] with planner_update or planner_remove.\n${body}`,
    link,
  });
}

/* ───────────────────────────── planner_update ───────────────────────────── */

export const plannerUpdateParams: ToolParameterSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The item's id, as planner_list or planner_add gave it (n_…)." },
    tick: { type: "string", description: "A checklist item to tick: its text, or its 1-based number." },
    untick: { type: "string", description: "A checklist item to untick: its text, or its 1-based number." },
    done: { type: "boolean", description: "Mark the whole note done (true) or not done (false)." },
    markdown: { type: "string", description: "Replace the note's text with this (asks the user first)." },
    time: { type: "string", description: "Set the time, HH:MM, or 'none' to clear it (asks first)." },
    color: { type: "string", enum: Object.keys(NOTE_COLORS), description: "Change the colour (asks first)." },
    day: { type: "string", description: "Move it to this day: YYYY-MM-DD, tomorrow, a weekday… (asks first)." },
    remind_at: { type: "string", description: "Set its reminder (an in-app notification): HH:MM on its day, 'in 2 hours', an ISO time, or 'none' to clear it (asks first)." },
  },
  required: ["id"],
};

/** A tick or untick worked out against the note's text as it is now. */
function applyTicks(markdown: string, ops: { ref: unknown; checked: boolean }[]): { markdown: string; names: string[] } | { missing: unknown } {
  let next = markdown;
  const names: string[] = [];
  for (const op of ops) {
    const task = findTask(noteTasks(next), op.ref);
    if (!task) return { missing: op.ref };
    next = setTaskLine(next, task.line, op.checked) ?? next;
    names.push(task.text);
  }
  return { markdown: next, names };
}

export async function plannerUpdate(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const id = str(args.id).replace(/^\[|\]$/g, "");
  if (!id) return hint("Which Planner item? Pass its id from planner_list.", HREF);
  const item = await ownItem(id, ctx);
  if (!item) return notFound(id, ctx);
  const d = nodeData(item);
  const name = itemName(item);
  const fromDay = itemDay(item);
  if (d.locked === true) return lockedHint(name, fromDay);

  const ticks = [
    ...(args.tick !== undefined && args.tick !== "" ? [{ ref: args.tick, checked: true }] : []),
    ...(args.untick !== undefined && args.untick !== "" ? [{ ref: args.untick, checked: false }] : []),
  ];
  const done = args.done === undefined || args.done === null || args.done === "" ? undefined : bool(args.done, false);
  // Models fill optional fields they were not asked about with "": that is "not given", never "clear".
  const newText = typeof args.markdown === "string" && args.markdown.trim() ? clipText(jsonbSafe(args.markdown.replace(/\r\n?/g, "\n")) as string, NOTE_CHARS).trim() : undefined;
  const timeGiven = args.time !== undefined && args.time !== "";
  const time = timeGiven ? parseTime(args.time) : undefined;
  const colorArg = args.color === undefined || args.color === "" ? undefined : colorOf(args.color);
  const today = localToday();
  const toDay = args.day === undefined || args.day === "" ? undefined : resolveDay(args.day, today);

  if (timeGiven && time === undefined) return hint(`"${clean(args.time, 20)}" is not a time — use HH:MM, or "none" to clear it. Nothing was changed.`, HREF);
  if (colorArg === null) return hint(`"${clean(args.color, 20)}" is not a note colour (${COLORS_LIST}). Nothing was changed.`, HREF);
  if (toDay === null) return hint(`"${clean(args.day, 40)}" is not a day I can read — give YYYY-MM-DD, tomorrow or a weekday. Nothing was changed.`, HREF);
  // A reminder (lib/schedule): a moment, or null to clear it; read against the day it will be on.
  const remindGiven = args.remind_at !== undefined && args.remind_at !== null && args.remind_at !== "";
  const remind = !remindGiven ? undefined : /^(none|no|clear|off|null|remove)$/i.test(String(args.remind_at).trim()) ? null : reminderFor(args.remind_at, toDay ?? fromDay);
  if (typeof remind === "string") return hint(`Nothing was changed: ${remind}.`, HREF, "Give the reminder as HH:MM on the note's day, 'in 2 hours', an ISO time, or 'none' to clear it.");

  const contentChange = ticks.length > 0 || done !== undefined || newText !== undefined || time !== undefined || colorArg !== undefined;
  if (!contentChange && toDay === undefined && !remindGiven) {
    return hint("Nothing was changed: say what to change — tick, untick, done, markdown, time, color, day or remind_at.", HREF);
  }
  if ((contentChange || remindGiven) && item.kind !== "note") {
    return hint(
      `"${name}" is a ${KIND_WORD[item.kind] ?? item.kind}: from chat it can only be moved to another day (day) or removed.`,
      fromDay ? plannerHref("day", fromDay, item.id) : HREF,
    );
  }
  if (toDay && toDay === fromDay && !contentChange && !remindGiven) return hint(`"${name}" is already on ${shortDay(toDay)}. Nothing was changed.`, plannerHref("day", toDay, item.id));

  const markdownNow = typeof d.markdown === "string" ? d.markdown : "";
  // Checked now, so a card never asks about a box that does not exist.
  if (ticks.length) {
    const trial = applyTicks(newText ?? markdownNow, ticks);
    if ("missing" in trial) {
      const tasks = noteTasks(newText ?? markdownNow);
      return hint(
        `No checklist item matches "${clean(trial.missing, 60)}" in "${name}". Nothing was changed.`,
        fromDay ? plannerHref("day", fromDay, item.id) : HREF,
        tasks.length
          ? asData("PLANNER DATA — the note's checklist", tasks.map((t, i) => `${i + 1}. [${t.checked ? "x" : " "}] ${clean(t.text, 100)}`).join("\n"), 1500)
          : "That note has no checklist.",
      );
    }
  }

  const moving = toDay !== undefined && toDay !== fromDay;
  const needsCard = newText !== undefined || time !== undefined || colorArg !== undefined || moving || remindGiven;
  const remindNow = remindGiven ? ((await svc.scheduleRemindersForItem(id)) ?? [])[0]?.nextRun ?? null : null;
  let approvedText = newText;
  if (needsCard) {
    const oneLiners = [
      moving ? `Move "${name}" ${fromDay ? shortDay(fromDay) : "(no day)"} → ${shortDay(toDay!)}` : "",
      time !== undefined ? `Time of "${name}": ${isTime(d.time) ? d.time : "none"} → ${time ?? "none"}` : "",
      colorArg ? `Colour of "${name}": ${isNoteColor(d.color) ? d.color : "yellow"} → ${colorArg}` : "",
      remindGiven ? `Reminder for "${name}": ${remindNow ? whenLabel(remindNow) : "none"} → ${typeof remind === "number" ? whenLabel(remind) : "none"}` : "",
      ...ticks.map((t) => `${t.checked ? "Tick" : "Untick"} "${clean(t.ref, 60)}"`),
      done !== undefined ? `Mark "${name}" ${done ? "done" : "not done"}` : "",
    ].filter(Boolean);
    const answer = await askApproval(ctx, {
      title: newText !== undefined ? `Change the text of "${name}"?` : oneLiners.length === 1 ? `${oneLiners[0]}?` : `Change "${name}" on the Planner?`,
      ...(newText !== undefined ? { detail: [...oneLiners, "The new text is below; you can edit it before approving."].join(" · ") } : {}),
      preview: { title: "Planner", markdown: newText !== undefined ? newText : oneLiners.map((l) => `- ${l}`).join("\n") },
      approveLabel: moving && newText === undefined && oneLiners.length === 1 ? "Move" : "Change",
      allowRevise: false,
      editable: newText !== undefined,
    });
    if (isToolResult(answer)) return answer;
    if (answer.edited && newText !== undefined) approvedText = clipText(jsonbSafe(answer.edited) as string, NOTE_CHARS).trim();
  }
  if (ctx.signal?.aborted) return stopped();

  // The content: one merge into the note's data, compare-and-set against the text it was worked
  // out from, so an edit made on the board meanwhile is never overwritten.
  const changes: string[] = [];
  if (contentChange) {
    let outcome: Awaited<ReturnType<typeof svc.plannerPatchItem>> = null;
    let tickedNames: string[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = attempt ? await ownItem(id, ctx) : item;
      if (!current) return notFound(id, ctx);
      const was = typeof nodeData(current).markdown === "string" ? (nodeData(current).markdown as string) : "";
      let markdown = was;
      if (approvedText !== undefined) {
        // The user approved replacing the text they had; text changed on the board since is not theirs to lose.
        if (was !== markdownNow) {
          return hint(`"${name}" was changed on the Planner while the card was open, so nothing was changed.`, fromDay ? plannerHref("day", fromDay, id) : HREF, "Say so; the user can ask again.");
        }
        markdown = approvedText;
      }
      if (ticks.length) {
        const ticked = applyTicks(markdown, ticks);
        if ("missing" in ticked) return hint(`No checklist item matches "${clean(ticked.missing, 60)}" in "${name}" any more. Nothing was changed.`, HREF);
        markdown = ticked.markdown;
        tickedNames = ticked.names;
      }
      const patch: Obj = {};
      if (markdown !== was) patch.markdown = markdown;
      if (done !== undefined) patch.done = done;
      if (time !== undefined) patch.time = time;
      if (colorArg) patch.color = colorArg;
      if (!Object.keys(patch).length) {
        outcome = { ok: true, item: current };
        break;
      }
      // Compare-and-set whenever the text is written: it was worked out from `was`.
      outcome = await svc.plannerPatchItem(id, patch, "markdown" in patch ? { markdownWas: was } : {});
      if (!outcome || outcome.ok || outcome.reason !== "changed") break;
    }
    if (!outcome) return NO_DB();
    if (!outcome.ok) {
      if (outcome.reason === "locked") return lockedHint(name, fromDay);
      if (outcome.reason === "not_found") return notFound(id, ctx);
      return hint(`"${name}" was changed on the Planner while this was being done, so nothing was changed.`, fromDay ? plannerHref("day", fromDay, id) : HREF, "Say so; the user can ask again.");
    }
    const after = noteTasks(typeof nodeData(outcome.item).markdown === "string" ? (nodeData(outcome.item).markdown as string) : "");
    const progress = after.length ? ` (${after.filter((t) => t.checked).length}/${after.length} ticked)` : "";
    for (let i = 0; i < ticks.length; i++) changes.push(`${ticks[i].checked ? "ticked" : "unticked"} "${clean(tickedNames[i] ?? ticks[i].ref, 60)}"${i === ticks.length - 1 ? progress : ""}`);
    if (done !== undefined) changes.push(done ? "marked done" : "marked not done");
    if (approvedText !== undefined) changes.push("replaced its text");
    if (time !== undefined) changes.push(time ? `set the time to ${time}` : "cleared the time");
    if (colorArg) changes.push(`made it ${colorArg}`);
  }

  let landed = fromDay;
  const pages = [item.page];
  if (moving) {
    if (ctx.signal?.aborted) return stopped();
    const moved = await svc.plannerMoveItem(id, toDay!);
    if (!moved) return NO_DB();
    if (!moved.ok) {
      if (moved.reason === "locked") return lockedHint(name, fromDay);
      if (moved.reason === "not_found") return notFound(id, ctx);
    } else {
      landed = toDay!;
      pages.push(moved.item.page);
      changes.push(`moved it from ${fromDay ? shortDay(fromDay) : "its page"} to ${shortDay(toDay!)}`);
    }
  }
  if (remindGiven) {
    // The note keeps one reminder: the new one replaces whatever it had.
    await svc.scheduleClearReminders(id);
    const set = typeof remind === "number" ? await setReminders(ctx, item.property, [{ itemId: id, at: remind, text: name }]) : null;
    changes.push(typeof remind === "number" ? (set?.size ? `set its reminder for ${whenLabel(remind)}` : "could NOT set its reminder (say so)") : "cleared its reminder");
  }
  const sentence = changes.length ? changes.join(", ") : "nothing needed changing";
  const href = landed ? plannerHref("day", landed, id) : HREF;
  announce(ctx, {
    id: `planner-item:${id}`,
    title: `Planner — ${landed ? shortDay(landed) : "note"}`,
    href,
    excerpt: `"${name}": ${sentence}`,
    pages,
  });
  return fit({
    headline: `"${clean(name, 60)}": ${sentence}`,
    note: `Done on the user's Planner: ${sentence}${landed ? ` (now on ${longDay(landed)})` : ""}. Tell the user in one line.`,
    link: { href, label: "Open Planner" },
  });
}

/* ───────────────────────────── planner_remove ───────────────────────────── */

export const plannerRemoveParams: ToolParameterSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "One item's id (from planner_list or planner_add)." },
    ids: { type: "array", items: { type: "string" }, description: `Several ids at once, up to ${MAX_IDS}.` },
  },
};

export async function plannerRemove(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const svc = services();
  const ids = [...new Set([...list(args.ids, MAX_IDS + 1), ...list(args.id, MAX_IDS + 1)].map((i) => i.replace(/^\[|\]$/g, "")))].filter(Boolean);
  if (!ids.length) return hint("Which Planner items? Pass their ids from planner_list.", HREF);
  if (ids.length > MAX_IDS) return hint(`Nothing was removed: at most ${MAX_IDS} items go in one call.`, HREF);

  const found = await Promise.all(ids.map((id) => ownItem(id, ctx)));
  const missing = ids.filter((_, i) => !found[i]);
  const own = found.filter((i): i is NonNullable<typeof i> => !!i);
  const locked = own.filter((i) => nodeData(i).locked === true);
  const removable = own.filter((i) => nodeData(i).locked !== true);
  const skipped = [
    ...(missing.length ? [`not found in this property's planner: ${missing.map((m) => clean(m, 30)).join(", ")}`] : []),
    ...(locked.length ? [`locked, so kept: ${locked.map((i) => `"${itemName(i)}"`).join(", ")}`] : []),
  ];
  if (!removable.length) {
    return hint(
      locked.length && !missing.length ? `Nothing was removed: ${locked.length === 1 ? `"${itemName(locked[0])}" is` : "they are"} locked on the Planner.` : "Nothing was removed: no such item in this property's planner.",
      HREF,
      `${skipped.join("; ")}. Use planner_list for ids; locked items are unlocked on the planner page itself.`,
    );
  }

  const describe = (i: (typeof removable)[number]) => {
    const day = itemDay(i);
    return `${day ? shortDay(day) : "(no day)"} · "${itemName(i)}" (${KIND_WORD[i.kind] ?? i.kind})`;
  };
  const first = removable[0];
  const answer = await askApproval(ctx, {
    title: removable.length === 1 ? `Delete "${itemName(first)}" from ${itemDay(first) ? shortDay(itemDay(first)!) : "the Planner"}?` : `Delete ${removable.length} items from the Planner?`,
    detail: `This can't be undone from chat.${removable.some((i) => i.kind === "doc") ? " A document card goes; its AI Flow document is kept." : ""}${skipped.length ? ` Not included — ${skipped.join("; ")}.` : ""}`,
    preview: { title: "Planner", markdown: removable.map((i) => `- ${describe(i)}`).join("\n") },
    approveLabel: "Delete",
    allowRevise: false,
    editable: false,
  });
  if (isToolResult(answer)) return answer;
  if (ctx.signal?.aborted) return stopped();

  const deleted = await svc.plannerDeleteItems(removable.map((i) => i.id));
  if (!deleted) return NO_DB();
  const gone = new Set(deleted.map((r) => r.id));
  const removed = removable.filter((i) => gone.has(i.id));
  // Locked between the card and the delete (the statement refuses it): kept, and said so.
  const kept = removable.filter((i) => !gone.has(i.id));
  if (!removed.length) return hint("Nothing was removed: the items were locked or deleted on the Planner meanwhile.", HREF);
  const day = itemDay(removed[0]);
  announce(ctx, {
    id: `planner-remove:${removed.map((i) => i.id).sort().join(",").slice(0, 200)}`,
    title: `Planner — ${removed.length === 1 && day ? shortDay(day) : `${removed.length} items removed`}`,
    href: day ? plannerHref("day", day) : HREF,
    excerpt: `Removed ${removed.map((i) => `"${itemName(i)}"`).join(", ")}`,
    pages: deleted.map((r) => r.page),
  });
  const notes = [...skipped, ...(kept.length ? [`kept (locked meanwhile): ${kept.map((i) => `"${itemName(i)}"`).join(", ")}`] : [])];
  return fit({
    headline: removed.length === 1 ? `Deleted "${clean(itemName(removed[0]), 60)}" from the Planner` : `Deleted ${removed.length} items from the Planner`,
    note: `Removed from the user's Planner: ${removed.map((i) => describe(i)).join("; ")}.${notes.length ? ` Not removed — ${notes.join("; ")}.` : ""} Tell the user in one line.`,
    link: { href: day ? plannerHref("day", day) : HREF, label: "Open Planner" },
  });
}

export const plannerTools: ToolDefinition[] = [
  define("planner_add", plannerAddParams, plannerAdd),
  define("planner_list", plannerListParams, plannerList),
  define("planner_update", plannerUpdateParams, plannerUpdate),
  define("planner_remove", plannerRemoveParams, plannerRemove),
];
