/**
 * Scheduled free tasks, reminders and the in-app notifications they raise — the shapes the store,
 * the ticker, the chat tools, the API routes and the Settings → Schedules page share.
 *
 * Why only free work: a scheduled run happens while nobody is watching, so it cannot show the
 * "this spends credits" card every paid step asks with, and that card has no off switch.
 * So the kinds below are the free ones — a crawl, a Search Console
 * refresh, a local backup, an llms.txt rebuild without AI — and a reminder. A knowledge-base sync
 * embeds pages on the user's key, so it is not one of them (NOT_SCHEDULABLE says why).
 *
 * Client-safe: pure types and functions, no server imports.
 */

/** A task the ticker runs. "reminder" only raises a notification. */
export type ScheduleKind = "audit" | "internal_links" | "gsc_refresh" | "backup" | "llms_refresh" | "reminder";

export const TASK_KINDS: readonly Exclude<ScheduleKind, "reminder">[] = ["audit", "internal_links", "gsc_refresh", "backup", "llms_refresh"];

export const isScheduleKind = (v: unknown): v is ScheduleKind =>
  typeof v === "string" && (v === "reminder" || (TASK_KINDS as readonly string[]).includes(v));

/** How often: every day, one weekday a week, one day a month, or once. Times are the user's local clock. */
export type CadenceEvery = "daily" | "weekly" | "monthly" | "once";

export interface Cadence {
  every: CadenceEvery;
  /** weekly: 0 = Sunday … 6 = Saturday (Date#getDay). */
  weekday?: number;
  /** monthly: 1–31; a month without that day runs on its last day. */
  monthDay?: number;
  /** once: the local day, YYYY-MM-DD. */
  date?: string;
  /** Local time of day, "HH:MM". */
  time: string;
}

/** Who made it: AI chat (on the user's approval) or the user on a page. */
export type ScheduleCreator = "chat" | "member";

/** What the last run did. "running" is written when a run starts; "waiting" when it could not start yet. */
export type ScheduleRunStatus = "running" | "done" | "error" | "skipped" | "interrupted" | "waiting";

export interface ScheduleResult {
  status: ScheduleRunStatus;
  /** ISO time it started (running) or ended. */
  at: string;
  /** One line for the list: "Health 82 · 148 pages · 12 errors". */
  summary: string;
  /** In-app page with the result (an audit run, the Backup page). */
  href?: string;
}

/** Per-kind settings (max_pages, source…); a reminder's text and the planner note it belongs to. */
export interface ScheduleParams {
  max_pages?: number;
  source?: string;
  text?: string;
  itemId?: string;
  [key: string]: unknown;
}

export interface ScheduleRecord {
  id: string;
  seq: number;
  /** The property it belongs to, as the header picker spells it ("sc-domain:kelmio.example"). */
  property: string;
  /** Its Brain (lib/brain/scope): what a chat may see and change. */
  scope: string;
  kind: ScheduleKind;
  params: ScheduleParams;
  cadence: Cadence;
  /** ISO; null once a one-time schedule has run. */
  nextRun: string | null;
  lastRun: string | null;
  lastResult: ScheduleResult | null;
  enabled: boolean;
  createdBy: ScheduleCreator;
  createdAt: string;
  updatedAt: string;
}

/** One in-app notification: a reminder that came due, or a scheduled task that finished. */
export interface NotificationRecord {
  id: string;
  kind: "reminder" | "task";
  tone: "info" | "success" | "error";
  title: string;
  body: string;
  /** In-app path "Open" goes to (isAppPath-checked on both sides). */
  href: string | null;
  property: string | null;
  scheduleId: string | null;
  /** When it was due (a reminder's time; a task's end). */
  dueAt: string;
  createdAt: string;
  readAt: string | null;
}

/** GET /api/notifications. */
export interface NotificationsResponse {
  notifications: NotificationRecord[];
  /** Unread and due, all of them (the list is capped). */
  unread: number;
}

/** GET /api/schedules. */
export interface SchedulesResponse {
  schedules: ScheduleRecord[];
}

/* ───────────────────────────── words ───────────────────────────── */

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "kelmio.example" from any way a property is spelled (sc-domain:, https://www.…/). */
export function siteLabel(property: string | null | undefined): string {
  const text = String(property ?? "")
    .trim()
    .replace(/^sc-domain:/i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "");
  return text || "this property";
}

const ordinal = (n: number): string => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
};

/** "Every Monday 09:00", "Every day 07:30", "Monthly on the 1st, 09:00", "Once, Fri 16 Oct 2026 09:00". */
export function describeCadence(c: Cadence): string {
  if (c.every === "daily") return `Every day ${c.time}`;
  if (c.every === "weekly") return `Every ${WEEKDAY_NAMES[c.weekday ?? 1] ?? "Monday"} ${c.time}`;
  if (c.every === "monthly") return `Monthly on the ${ordinal(c.monthDay ?? 1)}, ${c.time}`;
  return `Once, ${c.date ? dayLabel(c.date) : "?"} ${c.time}`;
}

/** "Fri 16 Oct 2026" for a YYYY-MM-DD. */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${DOW[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "Fri 16 Oct 2026, 09:00" in the machine's local time (the server runs on the user's machine). */
export function whenLabel(iso: string | number | Date | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return `${DOW[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const SOURCE_WORDS: Record<string, string> = {
  gsc: "pages from Search Console",
  sitemap: "pages from the sitemap",
  kb: "pages from the knowledge base",
  crawl: "pages found by crawling",
};

/**
 * What a schedule does, in the words its approval card and the Schedules page use:
 * "audit kelmio.example (up to 500 pages, no paid checks)".
 */
export function describeTask(kind: ScheduleKind, params: ScheduleParams, property: string | null | undefined): string {
  const site = siteLabel(property);
  switch (kind) {
    case "audit":
      return `audit ${site} (up to ${params.max_pages ?? 150} pages, no paid checks)`;
    case "internal_links":
      return `crawl ${site}'s internal links (${SOURCE_WORDS[String(params.source ?? "gsc")] ?? "pages from Search Console"})`;
    case "gsc_refresh":
      return `refresh ${site}'s Search Console reports`;
    case "backup":
      return "back up RanknestAI to this computer (no API keys or settings)";
    case "llms_refresh":
      return `rebuild ${site}'s llms.txt (up to ${params.max_pages ?? 120} pages, ${SOURCE_WORDS[String(params.source ?? "gsc")] ?? "pages from Search Console"}, no AI summary)`;
    case "reminder":
      return `remind you: “${String(params.text ?? "").slice(0, 120)}”`;
  }
}

/** The title a finished task's notification and the list row use: "Site audit of kelmio.example". */
export function taskTitle(kind: ScheduleKind, property: string | null | undefined): string {
  const site = siteLabel(property);
  switch (kind) {
    case "audit":
      return `Site audit of ${site}`;
    case "internal_links":
      return `Internal-links crawl of ${site}`;
    case "gsc_refresh":
      return `Search Console refresh for ${site}`;
    case "backup":
      return "Backup to this computer";
    case "llms_refresh":
      return `llms.txt rebuild for ${site}`;
    case "reminder":
      return "Reminder";
  }
}

/** One line: "Every Monday 09:00: audit kelmio.example (up to 500 pages, no paid checks)". */
export const scheduleLine = (s: Pick<ScheduleRecord, "kind" | "params" | "cadence" | "property">): string =>
  s.kind === "reminder"
    ? `${s.cadence.date ? dayLabel(s.cadence.date) : ""} ${s.cadence.time}: ${describeTask(s.kind, s.params, s.property)}`.trim()
    : `${describeCadence(s.cadence)}: ${describeTask(s.kind, s.params, s.property)}`;

/**
 * Asked for, but never schedulable: each costs credits, and a scheduled run cannot ask first. The
 * chat tool refuses these with the reason, so the model can tell the user what to do instead.
 */
export const NOT_SCHEDULABLE: readonly { words: readonly string[]; reason: string }[] = [
  {
    words: ["kb", "kb_sync", "knowledge", "knowledge_base", "embeddings", "embed"],
    reason: "a knowledge-base sync embeds every page with your embedding key, which spends, and a scheduled run cannot ask first. Sync it from the Knowledge Base page when you want it",
  },
  {
    words: ["cwv", "lighthouse", "core_web_vitals", "pagespeed"],
    reason: "Lighthouse (Core Web Vitals) runs on DataForSEO credits. A scheduled audit runs with no paid checks; run Lighthouse from Site Audits or AI chat when you want it",
  },
  {
    words: ["ai_visibility", "visibility", "geo", "brand_performance", "ai_responses", "prompt_research"],
    reason: "AI visibility, AI responses and prompt research spend DataForSEO credits or your AI model on every run, and a scheduled run cannot ask first",
  },
  {
    words: ["keyword", "keywords", "keyword_research", "rank", "ranks", "rank_check", "rank_tracking", "serp", "serp_analyzer", "backlinks", "backlink", "domain", "competitor", "competitors"],
    reason: "keyword, rank, SERP, backlink and competitor lookups spend DataForSEO credits on every run, and a scheduled run cannot ask first",
  },
  {
    words: ["content", "write", "write_content", "article", "brief", "content_brief", "carousel", "thumbnail", "image", "insights", "analysis", "audit_analyze", "report_pdf", "pdf"],
    reason: "writing, images, AI insights and AI reports run on your AI model or image credits, and a scheduled run cannot ask first",
  },
  {
    words: ["x", "twitter", "tweet", "x_search", "x_research", "post"],
    reason: "reading X needs a paid data provider, and RanknestAI never posts to X",
  },
];

/** Why `kind` (as the model wrote it) cannot be scheduled, or null when it is not a known paid one. */
export function notSchedulableReason(kind: string): string | null {
  const key = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const hit = NOT_SCHEDULABLE.find((n) => n.words.includes(key) || n.words.some((w) => key.split("_").includes(w) && w.length > 3));
  return hit?.reason ?? null;
}
