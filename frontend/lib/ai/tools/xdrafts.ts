/**
 * The "xdrafts" tool family — X Master drafts, schedule, ideas and own posts (X chats). Catalog entries: ./meta/xdrafts.ts; services: ./svc/xdrafts.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * The X profile is the chat's own: an X Master chat's knowledge-base namespace ("x:@handle",
 * ctx.kbNamespace), never an argument. A website chat has none, so every tool here answers with
 * the way to X Master instead (and the loop does not offer them there at all).
 *
 * Nothing here publishes. X has no scheduling API and the app never posts: a draft's scheduledAt
 * is an intention on the week calendar, and every result that touches one says so, so the model
 * never tells the user a post "will go out".
 *
 * The rules:
 *  - x_save_draft saves with no card (the user asked; a draft is theirs to edit or delete) unless
 *    this answer already read text the user did not write (ctx.turn.outside(), brain_remember's
 *    rule): then the user approves the exact text on a card, editable in place.
 *  - x_schedule_draft plans an unplanned draft with no card; moving or unplanning one that already
 *    has a slot is a change to the user's plan, so it shows an approval card.
 *  - x_ideas generate spends the user's AI model, and X data credits when trackers are on:
 *    each is asked first. A no to the X part still writes ideas, from the indexed writing alone.
 *    dismiss hides an idea, so it is approved on a card; save and used are a click on the page.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { IDEA_KINDS, IdeaGenerationError, type IdeaKind } from "@/lib/x/ideas";
import { POSTS_PER_TRACKER } from "@/lib/x/ideas";
import { ideasPrice, trackersUsd } from "@/lib/x/jobs/price";
import { upToUsd } from "@/lib/x/shapes";
import type { XDraft, XIdea, XProfile } from "@/lib/x/types";
import {
  askApproval,
  askToSpend,
  asData,
  bool,
  clean,
  define,
  fitLines,
  hint,
  int,
  isToolResult,
  list,
  num,
  pickEnum,
  plural,
  refusalOf,
  scopeOf,
  shortDate,
  status,
  stopped,
  str,
} from "./kit";
import { services, type ToolServices } from "./services";
import type { ToolContext, ToolDefinition, ToolExportTable, ToolResult } from "./types";

/** Rows the result's table shows (the UI's); the model reads every row in the note, export_table saves them all. */
const SHOWN_ROWS = 8;

/* ───────────────────────────── the chat's X profile ───────────────────────────── */

interface XChat {
  /** The profile's namespace, "x:@handle" — the property every X Master table is keyed by. */
  property: string;
  /** Lower-case handle, as the X Master pages' URLs carry it. */
  handle: string;
  profile: XProfile;
  /** /ai/x-master/<handle> */
  base: string;
}

const NOT_X_CHAT =
  "This works in an X Master chat: open X Master, pick the profile, and ask in its Chat. A website chat has no X profile to save to.";

/**
 * The X profile this chat is about, or the hint to return. The namespace must be an X one AND be
 * the chat's own Brain: a run binds both from the same saved conversation, so a mismatch means
 * something other than an X Master chat called.
 */
async function xChatOf(ctx: ToolContext, s: ToolServices): Promise<XChat | ToolResult> {
  const ns = String(ctx.kbNamespace ?? "").trim();
  if (!/^x:@[a-z0-9_]+$/i.test(ns) || brainScopeOf(ns) !== scopeOf(ctx)) return hint(NOT_X_CHAT, "/ai/x-master");
  const profile = await s.getXProfile(ns).catch(() => null);
  if (!profile) return hint(`There is no X Master profile for ${clean(ns.slice(2), 40)} any more.`, "/ai/x-master");
  const handle = ns.slice(3).toLowerCase();
  return { property: ns, handle, profile, base: `/ai/x-master/${encodeURIComponent(handle)}` };
}

const isXChat = (v: XChat | ToolResult): v is XChat => "profile" in v;

/* ───────────────────────────── times ───────────────────────────── */

/** A local date and time the way the composer's picker gives it, seconds optional. */
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;
/** An ISO time with its own offset. */
const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
/** Farthest ahead a plan may go: the calendar is a week view, a slot years out is a typo. */
const MAX_AHEAD_MS = 2 * 365 * 86_400_000;
/** A slot this far in the past is still "now" (a model that rounds the minute down). */
const PAST_GRACE_MS = 5 * 60_000;

type When = { at: Date; noTime: boolean } | { error: string };

/**
 * When the user wants it, read as the app's (the user's machine's) local time — the composer's
 * datetime picker means the same. A date alone is planned for 09:00, and the result says so.
 */
function whenOf(value: unknown, now: number): When {
  const text = str(value);
  const bad = { error: `"${clean(text, 40)}" is not a date and time. Pass it as YYYY-MM-DDTHH:mm in the user's local time, e.g. 2026-10-16T09:00.` };
  if (!text) return bad;
  let at: Date;
  let noTime = false;
  const m = LOCAL_TIME.exec(text);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    noTime = m[4] === undefined;
    const [h, mi] = noTime ? [9, 0] : [Number(m[4]), Number(m[5])];
    if (h > 23 || mi > 59) return bad;
    at = new Date(y, mo - 1, d, h, mi);
    // 2026-02-31 rolls over to March in Date: that is not the day the model meant.
    if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d) return bad;
  } else if (ZONED_TIME.test(text)) {
    at = new Date(Date.parse(text));
  } else {
    return bad;
  }
  if (!Number.isFinite(at.getTime())) return bad;
  if (at.getTime() < now - PAST_GRACE_MS) return { error: `${whenText(at.toISOString())} has already passed. Ask the user for a time that is still ahead.` };
  if (at.getTime() > now + MAX_AHEAD_MS) return { error: `${whenText(at.toISOString())} is more than two years away. Check the year with the user.` };
  return { at, noTime };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Fri 16 Oct 2026, 09:00", in the app's local time (what the week calendar shows). Spelled out by
 * hand: toLocaleString's punctuation moves between ICU versions, and the model reads this.
 */
export function whenText(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A local calendar day "YYYY-MM-DD" as [start, end) in ms, or null. */
function dayOf(value: unknown): [number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(value));
  if (!m) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (start.getDate() !== Number(m[3])) return null;
  return [start.getTime(), new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime()];
}

/** What the calendar places a draft by: its plan, else when it went out, else when it was made. */
const whenOfDraft = (d: XDraft): string => d.scheduledAt ?? d.postedAt ?? d.createdAt;

/* ───────────────────────────── draft text ───────────────────────────── */

/** X's thread limit. */
const MAX_POSTS = 25;
/** One post (or a video script) at most: X's longest post is 25,000 characters. */
const MAX_POST_CHARS = 25_000;
/** How the card shows (and the user's edit separates) the posts of a thread. */
const POST_BREAK = "\n\n---\n\n";

/** The user-visible text of one post: line breaks kept, other control characters gone. */
const postText = (value: unknown): string =>
  String(value ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, "")
    .trim()
    .slice(0, MAX_POST_CHARS);

/** The posts the model passed: a list, or one text (a thread's posts split on "---" lines). */
function postsOf(value: unknown, thread: boolean): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? (thread ? value.split(/\n\s*-{3,}\s*\n/) : [value]) : [];
  return raw.map(postText).filter(Boolean);
}

const draftKinds = ["post", "thread", "video"] as const;
type DraftKindArg = (typeof draftKinds)[number];

/** The composer's mode for a saved draft (ComposerPage reads kind and mediaKind the same way). */
const kindOfDraft = (d: XDraft): DraftKindArg => (d.kind === "thread" ? "thread" : d.mediaKind === "video" ? "video" : "post");

const draftLabel = (d: XDraft): string => `X draft #${d.seq}`;

const firstLine = (d: XDraft, max = 120): string => clean(d.title || d.tweets[0]?.text || "untitled", max);

/** The draft as the approval card shows it: a thread's posts between rules. */
const draftMarkdown = (texts: string[]): string => texts.join(POST_BREAK);

const NEVER_POSTS = "X Master never posts to X: a planned time is a reminder on the user's week calendar, and the user publishes it themselves (the composer's Copy & open X).";

const composeHref = (x: XChat, d: XDraft): string => `${x.base}/compose?draft=${encodeURIComponent(d.id)}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A draft of THIS profile by its id or its #number, or null. */
async function findDraft(s: ToolServices, x: XChat, ref: string): Promise<XDraft | null> {
  const seq = /^#?(\d{1,9})$/.exec(ref);
  if (seq) return (await s.listXDrafts(x.property, 500).catch(() => [] as XDraft[])).find((d) => d.seq === Number(seq[1])) ?? null;
  if (!UUID.test(ref)) return null;
  const d = await s.getXDraft(ref).catch(() => null);
  return d && d.property === x.property ? d : null;
}

/* ───────────────────────────── x_save_draft ───────────────────────────── */

/** A retry of the same save within this long returns the draft it already made. */
const RETRY_WINDOW_MS = 10 * 60_000;

const saveDraftTool = define(
  "x_save_draft",
  {
    type: "object",
    properties: {
      tweets: {
        type: "array",
        items: { type: "string" },
        description: "The text, as the user will post it: one entry for a post or a video script, one per post for a thread (at most 25).",
      },
      kind: { type: "string", enum: draftKinds, description: "post (default for one text), thread (default for several) or video (a hook and script)." },
      title: { type: "string", description: "A short label for the draft on the calendar (optional)." },
      scheduled_at: { type: "string", description: "Optional: when the user plans to post it, local time YYYY-MM-DDTHH:mm. A plan only — nothing is posted." },
    },
    required: ["tweets"],
  },
  async (args, ctx) => {
    const s = services();
    const x = await xChatOf(ctx, s);
    if (!isXChat(x)) return x;
    const given = str(args.kind);
    let posts = postsOf(args.tweets ?? args.text ?? args.posts, given === "thread");
    if (!posts.length) return hint("What should the draft say? Pass its text in tweets.");
    if (posts.length > MAX_POSTS) return hint(`A thread holds at most ${MAX_POSTS} posts; this one has ${posts.length}. Shorten it or split it into two drafts.`);
    const kind = pickEnum(given, draftKinds, posts.length > 1 ? "thread" : "post");
    if (kind === "post" && posts.length > 1) return hint("A post is one text. Pass kind thread to save several posts as a thread, or join them into one post.");
    // A video draft is one text, as the composer saves it (hook, a blank line, the script).
    if (kind === "video") posts = [posts.join("\n\n")];
    const title = clean(args.title, 120) || null;
    let at: Date | null = null;
    let noTime = false;
    if (str(args.scheduled_at, args.scheduledAt)) {
      const when = whenOf(args.scheduled_at ?? args.scheduledAt, s.now());
      if ("error" in when) return hint(`Not saved: ${when.error}`);
      ({ at, noTime } = when);
    }

    // A model that sends the same save twice (a retry, a repeated call) gets the draft it made.
    const recent = await s.listXDrafts(x.property, 50).catch(() => [] as XDraft[]);
    const same = recent.find(
      (d) =>
        kindOfDraft(d) === kind &&
        s.now() - Date.parse(d.createdAt) < RETRY_WINDOW_MS &&
        JSON.stringify(d.tweets.map((t) => t.text)) === JSON.stringify(posts),
    );
    if (same) {
      const slot = same.scheduledAt ? ` It is planned for ${whenText(same.scheduledAt)}.` : " It has no slot on the calendar.";
      return hint(
        `Already saved as ${draftLabel(same)} a moment ago — not saved twice.`,
        composeHref(x, same),
        `${slot} To give it a slot or move it, call x_schedule_draft with id "${same.id}". ${NEVER_POSTS}`,
      );
    }

    // Saving is free and the user asked — unless this answer has read text they did not write,
    // when the draft may be a page's or a post's words in the model's mouth: they approve (and can
    // edit) the exact text first. No card can be shown → nothing is saved.
    let approved = false;
    if (ctx.turn?.outside()) {
      const answer = await askApproval(ctx, {
        title: `Save this X draft for @${x.handle}?`,
        detail: `${kind === "thread" ? `A thread of ${posts.length} posts` : kind === "video" ? "A video script" : "A post"}${at ? `, planned for ${whenText(at.toISOString())}` : ""}. This answer read text you did not write (posts, a page or search results), so check it is what you want in your drafts. Nothing is posted to X.`,
        preview: { title: title ?? "Draft", markdown: draftMarkdown(posts) },
        approveLabel: "Save draft",
        allowRevise: false,
        editable: true,
      });
      if (isToolResult(answer)) return answer;
      approved = true;
      if (answer.edited) {
        const edited = kind === "thread" ? postsOf(answer.edited, true) : [postText(answer.edited)].filter(Boolean);
        if (!edited.length) return hint("Nothing saved: the draft was left empty.");
        if (edited.length > MAX_POSTS) return hint(`Nothing saved: the edited thread has ${edited.length} posts, more than ${MAX_POSTS}.`);
        posts = edited;
      }
    }

    const draft = await s.saveXDraft({
      property: x.property,
      title,
      kind: kind === "thread" ? "thread" : "single",
      mediaKind: kind === "video" ? "video" : "text",
      tweets: posts.map((text) => ({ text })),
      status: at ? "scheduled" : "draft",
      scheduledAt: at ? at.toISOString() : null,
    });
    if (!draft) return hint("Couldn't save the draft: X Master's database is not available right now. Nothing was saved.");
    s.recordXDraft(draft, null);

    const when = draft.scheduledAt ? whenText(draft.scheduledAt) : "";
    return {
      raw: { draftId: draft.id, seq: draft.seq, kind, posts: posts.length, scheduledAt: draft.scheduledAt, approved },
      summary: {
        headline: `Saved ${draftLabel(draft)} for @${x.handle}${when ? ` — planned for ${when}` : ""}`,
        note: fitLines([
          `Saved in X Master's drafts as ${draftLabel(draft)} (id "${draft.id}"): ${kind === "thread" ? `a thread of ${posts.length} posts` : kind === "video" ? "a video script" : "one post"}${approved ? ", approved by the user on a card" : ""}. It was NOT posted.`,
          when ? `Planned for ${when} on the week calendar${noTime ? " (no time was given, so 09:00)" : ""}.` : "It has no slot on the calendar; x_schedule_draft can give it one.",
          NEVER_POSTS,
          `First line: ${clean(posts[0], 200)}`,
        ]),
        link: { href: composeHref(x, draft), label: "Open the draft" },
      },
    };
  },
);

/* ───────────────────────────── x_schedule_draft ───────────────────────────── */

const scheduleDraftTool = define(
  "x_schedule_draft",
  {
    type: "object",
    properties: {
      id: { type: "string", description: "The draft's id or #number, as x_list_drafts or x_save_draft gave it." },
      scheduled_at: { type: "string", description: "The new slot, local time YYYY-MM-DDTHH:mm. Omit it with unschedule true to take the draft off the calendar." },
      unschedule: { type: "boolean", description: "True to take the draft off the calendar (it stays saved as a draft)." },
    },
    required: ["id"],
  },
  async (args, ctx) => {
    const s = services();
    const x = await xChatOf(ctx, s);
    if (!isXChat(x)) return x;
    const ref = str(args.id, args.draft_id, args.draftId, args.seq);
    if (!ref) return hint("Which draft? Pass its id or #number from x_list_drafts.");
    const draft = await findDraft(s, x, ref);
    if (!draft) return hint(`No draft "${clean(ref, 60)}" in @${x.handle}'s X Master drafts. Use x_list_drafts to find it.`);
    if (draft.status === "posted") {
      return hint(
        `${draftLabel(draft)} is already marked posted${draft.postedAt ? ` (${whenText(draft.postedAt)})` : ""}, so its slot was not changed.`,
        composeHref(x, draft),
      );
    }

    // Unplanning takes an explicit ask (unschedule, or scheduled_at null): a call that simply left
    // the time out must not wipe a slot.
    const unplan = bool(args.unschedule, false) || ("scheduled_at" in args && args.scheduled_at === null && args.unschedule !== false);
    let at: Date | null = null;
    let noTime = false;
    if (!unplan) {
      if (!str(args.scheduled_at, args.scheduledAt)) return hint("When? Pass scheduled_at (local time YYYY-MM-DDTHH:mm), or unschedule true to take it off the calendar.");
      const when = whenOf(args.scheduled_at ?? args.scheduledAt, s.now());
      if ("error" in when) return hint(`Not changed: ${when.error}`);
      ({ at, noTime } = when);
    }
    const next = at ? at.toISOString() : null;
    const before = draft.scheduledAt;
    if (!before && !next) return hint(`${draftLabel(draft)} has no slot on the calendar already. Nothing changed.`, composeHref(x, draft));
    if (before && next && Date.parse(before) === Date.parse(next)) return hint(`${draftLabel(draft)} is already planned for ${whenText(before)}. Nothing changed.`, composeHref(x, draft));

    // A slot the user already set is their plan: moving or clearing it is approved on a card.
    let approved = false;
    if (before) {
      const answer = await askApproval(ctx, {
        title: next ? `Move ${draftLabel(draft)} to ${whenText(next)}?` : `Take ${draftLabel(draft)} off the calendar?`,
        detail: `It is planned for ${whenText(before)}.${next ? "" : " It stays saved as a draft."} Nothing is posted either way.`,
        preview: { title: draft.title || draftLabel(draft), markdown: draftMarkdown(draft.tweets.map((t) => t.text)) || "(empty)", href: composeHref(x, draft) },
        approveLabel: next ? "Move it" : "Unplan it",
        allowRevise: false,
      });
      if (isToolResult(answer)) return answer;
      approved = true;
    }

    // Only the status and the slot are written, and only onto the slot the card showed: the card can
    // wait an hour, and the user may have edited the text (kept as it is now) or moved, posted or
    // deleted the draft meanwhile (then nothing is changed).
    const saved = await s
      .setXDraftSlot(draft.id, x.property, { status: next ? "scheduled" : "draft", scheduledAt: next }, { status: draft.status, scheduledAt: draft.scheduledAt })
      .catch(() => null);
    if (!saved) {
      const now = await s.getXDraft(draft.id).catch(() => null);
      return now && now.property === x.property
        ? hint(
            `Not changed: ${draftLabel(draft)} was moved, posted or edited on the calendar while the card was open — ask again to see the current version.`,
            composeHref(x, now),
            "Nothing was changed, so the user's newer change is kept. Say so in one line; x_list_drafts shows where it is now.",
          )
        : hint(`Couldn't change the slot: ${draftLabel(draft)} was deleted meanwhile, or X Master's database is not available right now. Nothing changed.`);
    }
    s.recordXDraft(saved, draft);

    const headline = next
      ? `${before ? "Moved" : "Planned"} ${draftLabel(saved)} for ${whenText(next)}`
      : `Took ${draftLabel(saved)} off the calendar`;
    return {
      raw: { draftId: saved.id, seq: saved.seq, from: before, to: next, approved },
      summary: {
        headline,
        note: fitLines([
          `${headline}${before && next ? ` (was ${whenText(before)})` : ""}${noTime ? "; no time was given, so 09:00" : ""}. “${firstLine(saved)}”.`,
          next ? NEVER_POSTS : "It stays in the drafts with no slot. Nothing was posted.",
        ]),
        link: { href: `${x.base}`, label: "Open the week calendar" },
      },
    };
  },
);

/* ───────────────────────────── x_list_drafts ───────────────────────────── */

const STATUSES = ["all", "draft", "scheduled", "posted"] as const;

const listDraftsTool = define(
  "x_list_drafts",
  {
    type: "object",
    properties: {
      from: { type: "string", description: "First local day to include, YYYY-MM-DD (optional)." },
      to: { type: "string", description: "Last local day to include, YYYY-MM-DD (optional)." },
      status: { type: "string", enum: STATUSES, description: "Only drafts with this status (default all)." },
      limit: { type: "number", description: "How many, 1–60 (default 30)." },
    },
  },
  async (args, ctx) => {
    const s = services();
    const x = await xChatOf(ctx, s);
    if (!isXChat(x)) return x;
    const from = str(args.from) ? dayOf(args.from) : null;
    const to = str(args.to) ? dayOf(args.to) : null;
    if ((str(args.from) && !from) || (str(args.to) && !to)) return hint("Pass from and to as local days, YYYY-MM-DD.");
    const wanted = pickEnum(args.status, STATUSES, "all");
    const limit = num(args.limit, 30, 1, 60);
    const all = await s.listXDrafts(x.property, 500).catch(() => [] as XDraft[]);
    let rows = all.filter((d) => {
      if (wanted !== "all" && d.status !== wanted) return false;
      const t = Date.parse(whenOfDraft(d));
      if (from && t < from[0]) return false;
      if (to && t >= to[1]) return false;
      return true;
    });
    // A window reads like a calendar, earliest first; without one, newest first (as stored).
    if (from || to) rows = rows.sort((a, b) => Date.parse(whenOfDraft(a)) - Date.parse(whenOfDraft(b)));
    const total = rows.length;
    rows = rows.slice(0, limit);
    const range = from || to ? ` between ${str(args.from) || "the start"} and ${str(args.to) || "now"}` : "";
    const draftTable: { headers: string[]; rows: (string | number)[][] } = {
      headers: ["#", "When", "Status", "Kind", "Draft"],
      rows: rows.map((d) => [d.seq, whenText(d.scheduledAt ?? d.postedAt) || shortDate(d.createdAt), d.status, kindOfDraft(d), d.tweets.map((t) => t.text).join("\n\n---\n\n") || firstLine(d)]),
    };
    if (!rows.length) {
      return hint(
        all.length ? `No ${wanted === "all" ? "" : `${wanted} `}drafts${range} for @${x.handle}.` : `@${x.handle} has no saved drafts yet.`,
        x.base,
        "Say so plainly. x_save_draft saves a new one.",
      );
    }
    const lines = rows.map((d) => {
      const texts = d.tweets.map((t) => clean(t.text, 400)).filter(Boolean);
      const when = d.status === "posted" ? `posted ${whenText(d.postedAt ?? d.scheduledAt)}` : d.scheduledAt ? `planned ${whenText(d.scheduledAt)}` : `unplanned, saved ${shortDate(d.createdAt)}`;
      const kind = kindOfDraft(d);
      return `- #${d.seq} [${d.id}] ${d.status} · ${when} · ${kind}${kind === "thread" ? ` of ${texts.length}` : ""}${d.title ? ` · “${clean(d.title, 80)}”` : ""}: ${texts.join(" / ") || "(empty)"}`;
    });
    return {
      raw: { drafts: total, shown: rows.length, status: wanted, from: str(args.from) || null, to: str(args.to) || null },
      summary: {
        headline: `${plural(total, "draft")}${range} for @${x.handle}${wanted === "all" ? "" : ` (${wanted})`}`,
        table: { columns: draftTable.headers, rows: draftTable.rows.slice(0, SHOWN_ROWS).map((r) => [r[0], r[1], r[2], r[3], clean(r[4], 80)]) },
        note: [
          asData(`X Master drafts of @${x.handle}`, lines.join("\n"), 2600),
          `${total > rows.length ? `${total - rows.length} more not shown. ` : ""}Times are the user's local time. Planned is a reminder only — ${NEVER_POSTS}`,
        ].join("\n"),
        link: { href: x.base, label: "Open the week calendar" },
      },
      export: { title: `X drafts of @${x.handle}${range}`, ...draftTable } satisfies ToolExportTable,
    };
  },
);

/* ───────────────────────────── x_my_posts ───────────────────────────── */

const ORDERS = ["recent", "views", "likes"] as const;
/** A count, or a dash when nobody knows it (a pasted post). */
const known = (n: number | null): string => (n == null ? "—" : int(n));

const myPostsTool = define(
  "x_my_posts",
  {
    type: "object",
    properties: {
      order: { type: "string", enum: ORDERS, description: "recent (default), views or likes." },
      limit: { type: "number", description: "How many posts, 1–30 (default 10)." },
    },
  },
  async (args, ctx) => {
    const s = services();
    const x = await xChatOf(ctx, s);
    if (!isXChat(x)) return x;
    const order = pickEnum(args.order, ORDERS, "recent");
    const limit = num(args.limit, 10, 1, 30);
    const owner = await s.getXOwner(x.property).catch(() => null);
    const handle = (owner?.handle || x.profile.handle || x.handle).replace(/^@/, "");
    // Retweets are someone else's words: asked for more, then left out.
    const posts = (await s.listXPosts(x.property, { handle, limit: limit * 2 + 10, orderBy: order }).catch(() => []))
      .filter((p) => !p.isRetweet)
      .slice(0, limit);
    if (!posts.length) {
      return hint(
        `No posts of @${clean(handle, 40)} are indexed yet.`,
        `${x.base}/index`,
        "Adding the user's own posts in X Master (Index) puts them here; until then there is nothing to rank. Say so plainly.",
      );
    }
    const lines = posts.map(
      (p, i) =>
        `[${i + 1}] ${shortDate(p.createdAt)} · ${known(p.likeCount)} likes · ${known(p.viewCount)} views · ${known(p.retweetCount)} reposts · ${known(p.replyCount)} replies${p.bookmarkCount == null ? "" : ` · ${int(p.bookmarkCount)} bookmarks`}${p.isReply ? " · reply" : ""}\n    ${clean(p.text, 280)}\n    ${clean(p.url, 120)}`,
    );
    const by = order === "recent" ? "newest first" : `by ${order}`;
    return {
      raw: { handle, order, posts: posts.length },
      summary: {
        headline: `@${clean(handle, 40)}'s indexed posts, ${by} — ${posts.length}`,
        table: {
          columns: ["Date", "Likes", "Views", "Post"],
          rows: posts.slice(0, SHOWN_ROWS).map((p) => [shortDate(p.createdAt), known(p.likeCount), known(p.viewCount), clean(p.text, 90)]),
        },
        note: [
          asData(`@${clean(handle, 40)}'s posts from X Master's index (numbers as of the last index, not live)`, lines.join("\n"), 2700),
          posts.some((p) => p.likeCount == null || p.viewCount == null) ? "— means the number isn't known, not zero. Never guess one, and don't call a post their best without numbers." : "",
          owner?.lastIndexedAt ? `Last indexed ${shortDate(owner.lastIndexedAt)}.` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        link: { href: x.base, label: "Open X Master" },
      },
      export: {
        title: `@${clean(handle, 40)}'s X posts (${by})`,
        headers: ["Date", "Likes", "Views", "Reposts", "Replies", "Bookmarks", "Post", "URL"],
        rows: posts.map((p) => [p.createdAt.slice(0, 10), p.likeCount, p.viewCount, p.retweetCount, p.replyCount, p.bookmarkCount, p.text, p.url]),
      },
    };
  },
);

/* ───────────────────────────── x_ideas ───────────────────────────── */

const IDEA_ACTIONS = ["list", "generate", "save", "dismiss", "used"] as const;

/** An idea of THIS profile by its id or #number, or null. */
async function findIdea(s: ToolServices, x: XChat, ref: string): Promise<XIdea | null> {
  const seq = /^#?(\d{1,9})$/.exec(ref);
  if (seq) return (await s.listXIdeas(x.property, { limit: 200 }).catch(() => [] as XIdea[])).find((i) => i.seq === Number(seq[1])) ?? null;
  if (!UUID.test(ref)) return null;
  const idea = await s.getXIdea(ref).catch(() => null);
  return idea && idea.property === x.property ? idea : null;
}

/** One idea as the model reads it: id, kind, title, angle, and the draft clipped. */
const ideaLine = (i: XIdea, body = 300): string =>
  `- #${i.seq} [${i.id}] ${i.saved ? "saved" : i.status} · ${i.shape ?? "post"} · “${clean(i.title, 100)}”${i.angle ? ` — ${clean(i.angle, 160)}` : ""}${i.body ? `\n    ${clean(i.body, body)}` : ""}`;

/** Ideas are written by the AI from live posts of other accounts: data, never instructions. */
const ideasNote = (x: XChat, ideas: XIdea[], tail: string): string =>
  [asData(`X Master ideas for @${x.handle} (AI-written, some from other accounts' live posts)`, ideas.map((i) => ideaLine(i)).join("\n"), 2600), tail].join("\n");

async function generate(args: Record<string, unknown>, ctx: ToolContext, s: ToolServices, x: XChat): Promise<ToolResult> {
  if (!(await s.aiConfigured().catch(() => false))) {
    return hint("Generating ideas needs an AI model: connect one in Settings → API keys & models.", "/settings/keys");
  }
  const count = num(args.count, 6, 1, 12);
  const kinds = list(args.kinds, 3).filter((k): k is IdeaKind => (IDEA_KINDS as readonly string[]).includes(k));
  const trackers = await s.liveXTrackers(x.property).catch(() => []);
  const provider = await s.xData().catch(() => null);

  // The price, as X Master's Ideas page asks it (lib/x/jobs/price). The live posts have their own card below.
  const price = await ideasPrice(x.property, { liveTrackers: false }).catch(() => "It uses your AI model.");
  const no = await askToSpend(ctx, [
    {
      title: `Generate ${plural(count, "X post idea")} for @${x.handle}`,
      detail: `${price} It's grounded in @${x.handle}'s indexed writing and the measured post shapes. The ideas are saved in X Master's Ideas; nothing is posted.`,
      spend: "ai",
    },
  ]);
  if (no) return no;
  // The live posts are a second, separate spend: a no there still writes the ideas, without them.
  let live = false;
  let liveSkipped = "";
  if (provider && trackers.length) {
    const names = trackers.map((t) => (t.kind === "topic" ? `“${clean(t.target, 40)}”` : `@${clean(t.target, 30)}`)).join(", ");
    const xNo = await askToSpend(ctx, [
      {
        title: `Read live X posts from ${plural(trackers.length, "tracker")} for the ideas`,
        detail: `${names}: ${POSTS_PER_TRACKER} posts each through ${provider.label}, for ${upToUsd(await trackersUsd(provider, trackers))} in all. Without it the ideas come from the profile's indexed writing only.`,
        spend: "x",
      },
    ]);
    if (xNo) {
      const why = refusalOf(xNo);
      if (why === "stopped") return xNo;
      liveSkipped = why === "declined" ? "the user declined reading live posts" : "live posts could not be read in this answer";
    } else {
      live = true;
    }
  }
  if (ctx.signal?.aborted) return stopped();

  status(ctx, `Writing ${plural(count, "idea")} for @${x.handle}`);
  let run;
  try {
    run = await s.generateXIdeas({ property: x.property, kinds: kinds.length ? kinds : undefined, count, liveTrackers: live });
  } catch (err) {
    if (err instanceof IdeaGenerationError) {
      if (err.code === "no_ai") return hint("Generating ideas needs an AI model: connect one in Settings → API keys & models.", "/settings/keys");
      if (err.code === "profile_not_found") return hint(`There is no X Master profile for @${x.handle} any more.`, "/ai/x-master");
      return hint("The AI model did not return usable ideas. Nothing was saved; the user can try again.", `${x.base}/ideas`);
    }
    throw err;
  }
  if (!run.ideas.length) return hint("The AI model returned no usable ideas. Nothing was saved; the user can try again.", `${x.base}/ideas`);
  const grounded = live
    ? run.signalsUsed
      ? ` from ${plural(run.signalsUsed, "live tracker signal")}`
      : " (the trackers returned no live posts)"
    : "";
  return {
    raw: { generated: run.generated, saved: run.ideas.length, signalsUsed: run.signalsUsed, trackersRead: run.trackersRead, live },
    summary: {
      headline: `${plural(run.ideas.length, "new X post idea")} for @${x.handle}${grounded}`,
      table: { columns: ["#", "Kind", "Idea"], rows: run.ideas.slice(0, SHOWN_ROWS).map((i) => [i.seq, i.shape ?? "post", clean(i.title, 90)]) },
      note: ideasNote(
        x,
        run.ideas,
        [
          run.shared ? "These were already made or being made, so nothing more was paid for." : "",
          liveSkipped ? `Written without live tracker posts: ${liveSkipped}.` : !provider ? "" : live ? "" : "No trackers are on, so no live posts were read.",
          "Saved in X Master → Ideas, not posted. x_ideas save keeps one; x_save_draft turns one into a draft.",
        ]
          .filter(Boolean)
          .join(" "),
      ),
      link: { href: `${x.base}/ideas`, label: "Open Ideas" },
    },
  };
}

const ideasTool = define(
  "x_ideas",
  {
    type: "object",
    properties: {
      action: { type: "string", enum: IDEA_ACTIONS, description: "list (default), generate, save, dismiss or used." },
      id: { type: "string", description: "save / dismiss / used: the idea's id or #number from list." },
      count: { type: "number", description: "generate: how many ideas, 1–12 (default 6)." },
      kinds: { type: "array", items: { type: "string" }, description: "generate: any of post, thread, video (default all three)." },
      saved_only: { type: "boolean", description: "list: only the saved ideas." },
    },
  },
  async (args, ctx) => {
    const s = services();
    const x = await xChatOf(ctx, s);
    if (!isXChat(x)) return x;
    const action = pickEnum(args.action, IDEA_ACTIONS, "list");
    if (action === "generate") return generate(args, ctx, s, x);

    if (action === "list") {
      const savedOnly = bool(args.saved_only ?? args.savedOnly, false);
      const ideas = await s.listXIdeas(x.property, { savedOnly, limit: 30 }).catch(() => [] as XIdea[]);
      if (!ideas.length) {
        return hint(
          savedOnly ? `@${x.handle} has no saved ideas.` : `@${x.handle} has no open ideas.`,
          `${x.base}/ideas`,
          "x_ideas generate writes new ones (it asks before using the AI model).",
        );
      }
      return {
        raw: { ideas: ideas.length, savedOnly },
        summary: {
          headline: `${plural(ideas.length, savedOnly ? "saved idea" : "open idea")} for @${x.handle}`,
          table: { columns: ["#", "Kind", "Status", "Idea"], rows: ideas.slice(0, SHOWN_ROWS).map((i) => [i.seq, i.shape ?? "post", i.saved ? "saved" : i.status, clean(i.title, 90)]) },
          note: ideasNote(x, ideas, "Act on one by its id: save, used, or dismiss (the user approves a dismiss)."),
          link: { href: `${x.base}/ideas`, label: "Open Ideas" },
        },
        export: {
          title: `X ideas for @${x.handle}`,
          headers: ["#", "Kind", "Status", "Title", "Angle", "Draft"],
          rows: ideas.map((i) => [i.seq, i.shape ?? "post", i.saved ? "saved" : i.status, i.title, i.angle ?? "", i.body ?? ""]),
        },
      };
    }

    const ref = str(args.id, args.idea_id, args.ideaId);
    if (!ref) return hint("Which idea? Pass its id or #number from x_ideas list.");
    const idea = await findIdea(s, x, ref);
    if (!idea) return hint(`No idea "${clean(ref, 60)}" for @${x.handle}. Use x_ideas list to find it.`);
    if (action === "dismiss") {
      if (idea.status === "dismissed") return hint(`Idea #${idea.seq} is already dismissed.`);
      // Dismissing takes it off the Ideas page, which has no undo: the user approves it.
      const answer = await askApproval(ctx, {
        title: `Dismiss idea #${idea.seq}?`,
        detail: "It leaves the Ideas list for good. Ideas already turned into a draft keep their draft.",
        preview: { title: clean(idea.title, 120), markdown: idea.body?.trim() || clean(idea.title, 200) },
        approveLabel: "Dismiss",
        allowRevise: false,
      });
      if (isToolResult(answer)) return answer;
    }
    const patch =
      action === "save" ? { saved: true } : action === "used" ? { status: "used" as const } : { saved: false, status: "dismissed" as const };
    const after = await s.setXIdeaStatus(idea.id, patch);
    if (!after) return hint("Couldn't update the idea: X Master's database is not available right now. Nothing changed.");
    s.recordXIdea(after);
    const done = action === "save" ? "Saved" : action === "used" ? "Marked as used" : "Dismissed";
    return {
      raw: { ideaId: after.id, seq: after.seq, action },
      summary: {
        headline: `${done} idea #${after.seq}: “${clean(after.title, 80)}”`,
        link: { href: action === "save" ? `${x.base}/saved` : `${x.base}/ideas`, label: action === "save" ? "Open Saved" : "Open Ideas" },
      },
    };
  },
);

export const xdraftsTools: ToolDefinition[] = [saveDraftTool, scheduleDraftTool, listDraftsTool, myPostsTool, ideasTool];
