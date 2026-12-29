/**
 * X Master's sums, apart from the pages so they can be tested: the study's hours on the user's own
 * clock, the week planner, what counts as ready, and what the extra views show.
 *
 * Pure: no DOM, no storage, no requests. Nothing here can start anything that costs money.
 */

import { WIZARD_STEPS, wizardSteps, type IndexationItem, type XDraft, type XIdea, type XProfile } from "@/lib/x/types";

/* ------------------------------------------------------------------ words */

const whole = (n: number): string => n.toLocaleString("en-US");
const some = (n: number, one: string, many = `${one}s`): string => `${whole(n)} ${n === 1 ? one : many}`;

/** "+12.4%", "-3.0%". */
export const signed = (n: number, digits = 1): string => `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;

/** p-values here run to 1e-308, so a raw number is unreadable; buckets are honest and legible. */
export function pLabel(p: number | null): string | null {
  if (p === null) return null;
  if (p < 1e-10) return "p < 1e-10";
  if (p < 0.001) return "p < 0.001";
  if (p < 0.01) return "p < 0.01";
  if (p < 0.05) return "p < 0.05";
  return `p = ${p.toFixed(2)}`;
}

export interface PostStats {
  replies?: number | null;
  reposts?: number | null;
  likes?: number | null;
  views?: number | null;
}

/** A post's counts in words: "18 replies, 22 reposts, 214 likes, 15,900 views". Missing ones are left out. */
export function statWords(s: PostStats): string {
  return [
    s.replies == null ? "" : some(s.replies, "reply", "replies"),
    s.reposts == null ? "" : some(s.reposts, "repost"),
    s.likes == null ? "" : some(s.likes, "like"),
    s.views == null ? "" : some(s.views, "view"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** A count, or a dash when nobody knows it. */
export const countOf = (n: number | null | undefined): string => (n == null ? "—" : Math.round(n).toLocaleString());

/** When a post went out. `hourUtc` is null when only its day is known. */
export function postedAt(p: { createdAt: string; hourUtc?: number | null }, weekday = false): string {
  const day = { ...(weekday ? { weekday: "short" as const } : {}), month: "short" as const, day: "numeric" as const };
  const at = new Date(p.createdAt);
  return p.hourUtc === null ? at.toLocaleDateString(undefined, day) : at.toLocaleString(undefined, { ...day, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** The letters shown when an account has no picture to show. */
export function initials(name: string): string {
  const words = name.replace(/^@/, "").split(/[\s_]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "").slice(0, 2)).toUpperCase();
}

/* ------------------------------------------------------------------ days and hours */

const two = (n: number): string => String(n).padStart(2, "0");

/** A day on the user's own clock: "2026-12-01". */
export const dayId = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export function dayDate(id: string): Date {
  const [y, m, d] = id.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export const clock = (hour: number): string => `${two(hour)}:00`;

export interface UtcHour {
  hour: number;
  medianLikes: number | null;
  liftPct?: number | null;
  n?: number | null;
}

export interface LocalHour {
  hour: number;
  lift: number;
  medianLikes: number | null;
  n: number | null;
}

/**
 * The study's hours on the user's own clock, 0 to 23. `offsetMinutes` is how far that clock is
 * ahead of UTC (330 in India).
 *
 * Where the difference isn't a whole number of hours, a local hour covers parts of two UTC hours and
 * takes the one its middle falls in. Adding 5.5 to an hour never gave a whole one, so in India no
 * hour was ever tinted.
 *
 * `liftPct` rather than raw median likes: it's measured against the population's own baseline, so
 * it's already controlled for account size.
 */
export function localHours(curve: readonly UtcHour[] | null | undefined, offsetMinutes: number): LocalHour[] {
  const byUtc = new Map((curve ?? []).map((h) => [h.hour, h]));
  const out: LocalHour[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const utc = ((Math.floor((hour * 60 + 30 - offsetMinutes) / 60) % 24) + 24) % 24;
    const h = byUtc.get(utc);
    if (typeof h?.liftPct === "number") out.push({ hour, lift: h.liftPct, medianLikes: h.medianLikes ?? null, n: h.n ?? null });
  }
  return out;
}

/** The hours worth pointing out, best first. Only ones above the baseline: a band over half the day says nothing. */
export const bestHours = (hours: readonly LocalHour[], count = 6): LocalHour[] =>
  hours
    .filter((h) => h.lift > 0)
    .sort((a, b) => b.lift - a.lift)
    .slice(0, count);

/** Monday-first week containing `anchor`. */
export function weekOf(anchor: Date): Date[] {
  const lead = (anchor.getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - lead + i));
}

/* ------------------------------------------------------------------ the planner */

/** Where a draft sits on the calendar, or null when it isn't on it. */
export const slotOf = (d: Pick<XDraft, "scheduledAt" | "postedAt">): string | null => d.scheduledAt ?? d.postedAt;

/** What the calendar shows on one day, earliest first. */
export function draftsOn<D extends Pick<XDraft, "scheduledAt" | "postedAt">>(drafts: readonly D[], day: string): D[] {
  return drafts
    .filter((d) => {
      const at = slotOf(d);
      return !!at && dayId(new Date(at)) === day;
    })
    .sort((a, b) => Date.parse(slotOf(a)!) - Date.parse(slotOf(b)!));
}

/** The day the planner opens on: today when something is on it, else the next day with something still to publish, else today. */
export function openingDay(drafts: readonly Pick<XDraft, "scheduledAt" | "postedAt" | "status">[], now: Date): string {
  const today = dayId(now);
  if (draftsOn(drafts, today).length) return today;
  const next = drafts
    .filter((d) => d.status !== "posted" && d.scheduledAt && dayId(new Date(d.scheduledAt)) > today)
    .map((d) => dayId(new Date(d.scheduledAt!)))
    .sort()[0];
  return next ?? today;
}

/** The first hour in view: one before the week's first planned post, or the start of the working day. */
export function openingHour(drafts: readonly Pick<XDraft, "scheduledAt" | "postedAt" | "status">[], week: readonly Date[]): number {
  const days = new Set(week.map(dayId));
  const shown = drafts.filter((d) => {
    const at = slotOf(d);
    return !!at && days.has(dayId(new Date(at)));
  });
  const ahead = shown.filter((d) => d.status !== "posted");
  const hours = (ahead.length ? ahead : shown).map((d) => new Date(slotOf(d)!).getHours());
  return hours.length ? Math.max(0, Math.min(...hours) - 1) : 8;
}

/** A time as a datetime-local field holds it. */
export const fieldTime = (when: Date): string => `${dayId(when)}T${two(when.getHours())}:${two(when.getMinutes())}`;

/**
 * A planned time: what its box shows (local time, to the minute), and the exact moment that stands for.
 * The box alone can't say the moment: it has no seconds, and when the clocks go back, one hour happens
 * twice. So a saved moment is kept beside it, and only a different time in the box replaces it.
 * `iso` is null when the box is empty, or isn't a real date.
 */
export interface Plan {
  readonly field: string;
  readonly iso: string | null;
}

export const NO_PLAN: Plan = { field: "", iso: null };

/** A saved moment, ready for its box. */
export function planAt(iso: string | null | undefined): Plan {
  const when = iso ? new Date(iso) : null;
  return when && !Number.isNaN(when.getTime()) ? { field: fieldTime(when), iso: when.toISOString() } : NO_PLAN;
}

/**
 * What the user put in the box. Going back to the time that was saved means that very moment. Anything
 * else is read as JavaScript reads a local time: the first of an hour that happens twice, and an hour
 * that's skipped moves forward (02:30 becomes 03:30).
 */
export function planTyped(field: string, saved: Plan = NO_PLAN): Plan {
  if (!field) return NO_PLAN;
  if (saved.iso && field === saved.field) return saved;
  const when = new Date(field);
  return { field, iso: Number.isNaN(when.getTime()) ? null : when.toISOString() };
}

/**
 * The time in an address (`?at=`). The planner writes a local one, as its box holds it. One with a zone
 * is an exact moment, so it's kept as one. Anything else is no time at all.
 */
export function planFromAddress(at: string | null | undefined): Plan {
  // A "+" in an address arrives as a space.
  const text = (at ?? "").trim().replace(/ (\d{2}:?\d{2})$/, "+$1");
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(text) ? planAt(text) : NO_PLAN;
}

/* ------------------------------------------------------------------ what works */

export type PostFormat = "text" | "image" | "video";

export const FORMATS: readonly { key: PostFormat; label: string; colour: string }[] = [
  { key: "text", label: "Text", colour: "var(--s1)" },
  { key: "image", label: "Image", colour: "var(--s2)" },
  { key: "video", label: "Video", colour: "var(--s3)" },
];

export const formatOf = (mediaKind: string): PostFormat =>
  mediaKind === "video" || mediaKind === "gif" ? "video" : mediaKind === "image" || mediaKind === "carousel" ? "image" : "text";

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** A round top for an axis, at or above `max`. */
export function niceTop(max: number): number {
  if (!(max > 0)) return 10;
  const step = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 4, 5, 6, 8, 10].find((m) => m * step >= max) ?? 10) * step;
}

/** Where a value sits between `lo` and `hi`, as a percentage kept inside the axis. */
export const along = (value: number, lo: number, hi: number): number =>
  hi > lo ? Math.min(100, Math.max(0, ((value - lo) / (hi - lo)) * 100)) : 0;

/** The smallest and largest of some values, out to the next `step`, with 0 always inside. */
export function axisRange(values: readonly number[], step: number): [lo: number, hi: number] {
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  return [Math.floor(lo / step) * step, Math.max(step, Math.ceil(hi / step) * step)];
}

/* ------------------------------------------------------------------ the score */

export interface Cuts {
  n: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/**
 * Where a score sits on the four blocks (Poor, Weak, Average, Strong), 0 to 100. Each block is a
 * quarter of the study's posts, so the marker moves within its block and never onto a border.
 */
export function stripAt(index: number, cuts: Cuts): number {
  const block = index >= cuts.p75 ? 3 : index >= cuts.p50 ? 2 : index >= cuts.p25 ? 1 : 0;
  const from = [0, cuts.p25, cuts.p50, cuts.p75][block];
  const to = [cuts.p25, cuts.p50, cuts.p75, Math.max(cuts.p90, cuts.p75 * 1.25)][block];
  const inside = to > from ? (index - from) / (to - from) : 0.5;
  return block * 25 + Math.min(0.96, Math.max(0.04, inside)) * 25;
}

/** A score's word, as a status mark. */
export const BAND_TONE: Record<string, "ok" | "mid" | "bad" | "off"> = { Strong: "ok", Average: "off", Weak: "mid", Poor: "bad" };

/* ------------------------------------------------------------------ templates */

export interface PartText {
  text: string;
  /** A {slot} to replace with your own words. */
  slot: boolean;
}

export interface TemplatePart {
  label: string;
  /** The label where there's room for it. */
  long: string;
  lines: PartText[][];
}

/** A template's shape, split at its blank lines so each part can be named. */
export function templateParts(skeleton: string): TemplatePart[] {
  const blocks = skeleton.split(/\n{2,}/).filter((b) => b.trim());
  return blocks.map((block, i) => {
    const [label, long] =
      blocks.length === 1
        ? ["Line", "The whole post"]
        : i === 0
          ? ["Opening", "Opening line"]
          : blocks.length > 2 && i === blocks.length - 1
            ? ["Close", "Closing line"]
            : ["Body", "Body"];
    const lines = block.split("\n").map((line) =>
      line
        .split(/(\{[^{}]+\})/)
        .filter(Boolean)
        .map((text) => (/^\{[^{}]+\}$/.test(text) ? { text: text.slice(1, -1), slot: true } : { text, slot: false })),
    );
    return { label, long, lines };
  });
}

export const partLines = (parts: readonly TemplatePart[]): number => parts.reduce((n, p) => n + p.lines.length, 0);

/** The first `max` lines of a template, for a card that opens to show the rest. */
export function firstLines(parts: readonly TemplatePart[], max: number): TemplatePart[] {
  let left = max;
  const out: TemplatePart[] = [];
  for (const part of parts) {
    if (left <= 0) break;
    const lines = part.lines.slice(0, left);
    left -= lines.length;
    out.push({ ...part, lines });
  }
  return out;
}

/* ------------------------------------------------------------------ boards */

export type ProfileStage = "setup" | "index" | "ready";

export const profileStage = (p: Pick<XProfile, "onboardedAt">, pending: number): ProfileStage =>
  !p.onboardedAt ? "setup" : pending > 0 ? "index" : "ready";

/** "2/7": the step a profile's setup stopped at, among the steps this copy has. The saved number counts all of them. */
export function setupStep(saved: number, live: boolean): string {
  const steps = wizardSteps(live);
  const next = WIZARD_STEPS.slice(saved).find((s) => steps.includes(s));
  return `${next ? steps.indexOf(next) + 1 : steps.length}/${steps.length}`;
}

export type IdeaStage = "New" | "Saved" | "Used";
export const IDEA_STAGES: readonly IdeaStage[] = ["New", "Saved", "Used"];

export const ideaStage = (i: Pick<XIdea, "status" | "saved">): IdeaStage => (i.status === "used" ? "Used" : i.saved ? "Saved" : "New");

export type DraftStage = "draft" | "planned" | "published";

export const draftStage = (d: Pick<XDraft, "status" | "scheduledAt">): DraftStage =>
  d.status === "posted" ? "published" : d.scheduledAt ? "planned" : "draft";

/** Ideas are written from what was live at the time, so a day is old. */
export const isStale = (createdAt: string, now: number): boolean => now - Date.parse(createdAt) > 86_400_000;

/* ------------------------------------------------------------------ the index */

/**
 * How many sources are ready. The list from /api/x/indexation holds every account, sample and file
 * once, so this is all of them. (Files used to be counted again from /api/x/assets, which made the
 * Index page say one more than the profile's card for every file.)
 */
export const readySources = (items: readonly Pick<IndexationItem, "indexed">[]): number => items.filter((i) => i.indexed).length;

export interface IndexedPost {
  id: string;
  handle: string;
  text: string;
  createdAt: string;
  /** Its address on X, when that's known. */
  url?: string;
  isRetweet?: boolean;
}

/** Posts by the day they were posted, on the user's own clock. */
export function postsByDay<P extends Pick<IndexedPost, "createdAt">>(posts: readonly P[]): Map<string, P[]> {
  const out = new Map<string, P[]>();
  for (const p of posts) {
    const at = new Date(p.createdAt);
    if (Number.isNaN(at.getTime())) continue;
    const id = dayId(at);
    const list = out.get(id);
    if (list) list.push(p);
    else out.set(id, [p]);
  }
  return out;
}

/** Every month from the first of `days` to now, oldest first: "2026-11". */
export function monthsTo(days: Iterable<string>, now: Date): string[] {
  const last = dayId(now).slice(0, 7);
  const first = [...days].sort()[0]?.slice(0, 7) ?? last;
  const out: string[] = [];
  let [y, m] = first.split("-").map(Number);
  // A post dated in the future, or a wrong date, must not make an endless list.
  for (let i = 0; i < 240; i += 1) {
    const id = `${y}-${two(m)}`;
    if (id > last) break;
    out.push(id);
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return out.length ? out : [last];
}

/** A month's days, with the column its first one starts in (Monday is 0). */
export function monthDays(month: string): { lead: number; days: string[] } {
  const [y, m] = month.split("-").map(Number);
  const length = new Date(y, m, 0).getDate();
  return { lead: (new Date(y, m - 1, 1).getDay() + 6) % 7, days: Array.from({ length }, (_, i) => `${month}-${two(i + 1)}`) };
}

/** A day's shade, 0 (none) to 4 (the busiest day). */
export const shade = (n: number, busiest: number): number => (n > 0 ? Math.max(1, Math.ceil((n / Math.max(1, busiest)) * 4)) : 0);

export interface Reach {
  handle: string;
  posts: number;
  /** The day of its oldest post. */
  from: string;
  /** How far back that is, next to the account that goes back furthest (0 to 1). */
  share: number;
}

/** How far back each account's posts go, in the order given. Accounts without posts are left out. */
export function reachBack(posts: readonly Pick<IndexedPost, "handle" | "createdAt">[], handles: readonly string[], now: Date): Reach[] {
  const key = (h: string) => h.replace(/^@/, "").toLowerCase();
  const rows = handles.flatMap((handle) => {
    const times = posts.filter((p) => key(p.handle) === key(handle)).map((p) => Date.parse(p.createdAt)).filter((t) => !Number.isNaN(t));
    return times.length ? [{ handle, posts: times.length, oldest: times.reduce((a, b) => Math.min(a, b)) }] : [];
  });
  const furthest = Math.max(1, ...rows.map((r) => now.getTime() - r.oldest));
  return rows.map((r) => ({
    handle: r.handle,
    posts: r.posts,
    from: dayId(new Date(r.oldest)),
    share: Math.min(1, Math.max(0, (now.getTime() - r.oldest) / furthest)),
  }));
}

/* ------------------------------------------------------------------ tracker timeline */

/** The stretch of time a set of posts covers, up to now. Null without any. */
export function timeSpan(times: readonly number[], now: number): { from: number; to: number } | null {
  const ok = times.filter((t) => Number.isFinite(t) && t <= now);
  if (!ok.length) return null;
  const from = ok.reduce((a, b) => Math.min(a, b));
  // Room before the oldest, so its dot isn't cut off.
  return { from: from - Math.max(60_000, (now - from) * 0.03), to: now };
}

/** Pages of X's own, which a link can look like a profile of. */
const X_PAGES = new Set(["home", "explore", "search", "i", "intent", "hashtag", "settings", "messages", "notifications", "share", "login", "signup"]);

/** The handle in what was typed or pasted: "@name", "name", or a link to the profile or one of its posts. Null when there isn't one. */
export function handleOf(text: string): string | null {
  const link = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/@?([^/?#\s]+)/i.exec(text.trim());
  if (link && X_PAGES.has(link[1].toLowerCase())) return null;
  const name = link ? link[1] : text.trim().replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,20}$/.test(name) ? name : null;
}
