/**
 * The dock's decisions that are not about pixels — where it shows, what counts as a draft, how a
 * row sent from a table joins what is already written, what a chat is called, which openers a
 * page gets. Pure (no React, no DOM), so they are testable on their own and shared by the dock,
 * the mini chat and the quick note.
 */

/* ------------------------------------------------------------------ where the dock shows */

/** Pages that are already a chat: the full AI Chat, and an X Master profile's own agent chat. */
const HIDDEN_ROUTES = [/^\/ai\/chat(\/|$)/, /^\/ai\/x-master\/[^/]+\/chat(\/|$)/];

/** Full-screen AI Flow canvases, whose minimap owns the bottom-right corner. */
const RAISED_ROUTES = [/^\/flow\/[^/]+\/?$/];

export const dockHiddenOn = (pathname: string): boolean => HIDDEN_ROUTES.some((re) => re.test(pathname));

/**
 * Pages with their own way into AI chat, where the Dock keeps only the quick note: the dashboard
 * (AI home) has a prompt box that hands off to AI chat, and a second chat input in the corner
 * would compete with it. The run it starts still shows in the Dock everywhere else.
 */
const CHAT_HIDDEN_ROUTES = [/^\/dashboard\/?$/];

export const chatLauncherHiddenOn = (pathname: string): boolean => CHAT_HIDDEN_ROUTES.some((re) => re.test(pathname));

/** The full AI chat page, where the user sees the reply itself (not X Master's own chat). */
export const chatPageOn = (pathname: string): boolean => /^\/ai\/chat(\/|$)/.test(pathname);

/** What the chat is doing that the user should know about, wherever they are. */
export interface ChatActivity {
  /** A reply is starting or being worked on. */
  busy?: boolean;
  /** The run is waiting for the user's Approve or Skip. */
  needsAnswer?: boolean;
  /** A reply finished while the chat was out of sight. */
  unread?: boolean;
  /** The user opened the mini chat on this very page (it stays until they leave the page). */
  openedHere?: boolean;
}

/**
 * Whether the chat launcher is hidden. On the dashboard it gives way to the prompt box only while
 * nothing in the chat needs the user: a run that is working, waiting for an Approve, or done
 * unread brings it back — otherwise a confirm card would sit on no screen at all and time out as
 * declined — and a panel opened there stays until the user leaves the page.
 */
export function chatLauncherHidden(pathname: string, activity: ChatActivity = {}): boolean {
  if (dockHiddenOn(pathname)) return true;
  if (!chatLauncherHiddenOn(pathname)) return false;
  return !(activity.busy || activity.needsAnswer || activity.unread || activity.openedHere);
}

export const dockRaisedOn = (pathname: string): boolean => RAISED_ROUTES.some((re) => re.test(pathname));

/* ------------------------------------------------------------------ quick note */

/** A markdown line's block prefix: heading marks, bullets, checkboxes, numbers, quotes. */
const LINE_PREFIX = /^\s*(?:#{1,6}\s*|[-*+]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s*|>\s*)*/;

/**
 * Whether a note has anything a person would call content — BlockNote leaves an empty heading,
 * checklist item or numbered item behind as "# ", "- [ ] ", "1. ", which is not a draft.
 */
export const noteHasContent = (markdown: string): boolean =>
  String(markdown ?? "")
    .split("\n")
    .some((line) => line.replace(LINE_PREFIX, "").replace(/[\s\\*_~`|-]/g, "").length > 0);

/* ------------------------------------------------------------------ rows sent to the dock */

/**
 * A row's text on its way to a panel — a note from "Add to notes", a question from "Ask AI"
 * (components/actions/rowActions.ts). The dock numbers them in order; a panel remembers the last
 * number it took, so it never takes one twice and never misses one sent while it was loading.
 */
export interface DockSeed {
  text: string;
  nonce: number;
}

/**
 * What a panel has not taken yet, as one block. Usually one row; several only when rows were
 * sent faster than the panel's first load. null when there is nothing new.
 */
export function takeSeeds(
  seeds: readonly DockSeed[] | null | undefined,
  taken: number,
): { text: string; nonce: number } | null {
  const fresh = (seeds ?? []).filter((s) => s.nonce > taken);
  if (!fresh.length) return null;
  const text = fresh
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");
  return { text, nonce: Math.max(...fresh.map((s) => s.nonce)) };
}

/** The dock's list once a panel has taken everything up to `nonce` — the same array when nothing goes. */
export const untakenSeeds = (seeds: DockSeed[], nonce: number): DockSeed[] =>
  seeds.some((s) => s.nonce <= nonce) ? seeds.filter((s) => s.nonce > nonce) : seeds;

/**
 * A sent row added to what is already there: it becomes the text when nothing has been written,
 * and goes after a blank line when something has — what the user wrote is never replaced.
 */
export const appendBlock = (
  current: string,
  block: string,
  written: (text: string) => boolean = (text) => text.trim().length > 0,
): string => {
  if (!block.trim()) return current;
  return written(current) ? `${current.trimEnd()}\n\n${block.trim()}` : block.trim();
};

/* ------------------------------------------------------------------ mini chat */

/** A chat's title before the server names it: its first user message's first eight words. */
export const chatTitle = (messages: { role: string; content: string }[]): string =>
  (messages.find((m) => m.role === "user")?.content ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 8)
    .join(" ")
    .slice(0, 80);

/** "just now", "5m ago", "3h ago", "2d ago", then a short date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * Openers for the page the user is on. One ending in "…" is a sentence to finish, so the mini
 * chat puts it in the composer instead of sending it. Each asks for something the chat's tools
 * can actually do. Pages without their own list get the capability prompts (aichat/capabilities),
 * which show what AI chat can make — and fill the composer, since several of them spend.
 */
const STARTERS: { match: RegExp; items: string[] }[] = [
  {
    match: /^\/dashboard\/planner/,
    items: [
      "Plan my week around…",
      "Suggest five blog topics I could schedule this month",
      "Which pages should I refresh first, based on my Search Console data?",
      "Draft a publishing checklist for a new article",
    ],
  },
  {
    match: /^\/dashboard\/trends/,
    items: [
      "Search the web for what's trending in my niche this week",
      "Which of my queries are rising fastest in Search Console?",
      "Turn a trending topic into three post ideas for my site",
      "Write an X thread about…",
    ],
  },
  {
    match: /^\/flow/,
    items: [
      "Outline an article about…",
      "Suggest ten headlines for my next post",
      "Find the questions people ask about…",
      "Which of my pages would make good material to repurpose?",
    ],
  },
  {
    match: /^\/geo\//,
    items: [
      "How visible is my brand in AI answers like ChatGPT?",
      "Which prompts should my brand show up for?",
      "How can I get cited more often in AI answers?",
      "Which competitors do AI assistants recommend instead of me?",
    ],
  },
  {
    match: /^\/ai\/x-master/,
    items: [
      "Draft three X posts about…",
      "What should I post on X this week?",
      "Turn my best-performing page into an X thread",
      "Write five hooks for a post about…",
    ],
  },
  {
    match: /^\/brain/,
    items: [
      "What have I worked on this week?",
      "What does my Brain know about my site's top topics?",
      "Which keywords have I researched but not written about?",
      "Summarise my recent AI visibility checks",
    ],
  },
];

/** The page's own openers, or null where the capability prompts are the better start. */
export const pageStarters = (pathname: string): string[] | null =>
  STARTERS.find((s) => s.match.test(pathname))?.items ?? null;

/** A starter to finish goes into the composer with its ellipsis turned into a space. */
export const isOpenStarter = (starter: string): boolean => starter.endsWith("…");
export const openStarterText = (starter: string): string => starter.replace(/…$/, " ");
