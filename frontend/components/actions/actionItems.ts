/**
 * Row actions — "Add to notes", "Copy" and "Ask AI" on any row or card of data in the app
 * (keyword research, rankings, trends, news, X, YouTube, RSS, audits, reports…).
 *
 * A table describes each row once as a RowActionItem; everything else is derived here, so the
 * three actions word things the same way everywhere:
 *   - notes get markdown (rowMarkdown) through the dock's quick note, where the user picks
 *     the day and can edit before saving;
 *   - the clipboard gets plain text (rowPlainText);
 *   - AI chat gets a ready question (rowPrompt) in the dock's mini chat, not sent — the user
 *     can edit it or just press Enter.
 *
 * The dock (components/minichat/Dock.tsx) listens for DOCK_REQUEST on window and sets
 * `detail.handled` synchronously, so a caller knows whether anything opened. It is mounted on
 * every page of the app shell except the two full-screen chats, where no data tables live.
 *
 * Third-party rows (news, posts, videos, feed items, search results, AI answers…) are marked
 * `thirdParty`: their note starts with our own line ("Saved from News") instead of somebody
 * else's headline, because a planner note's first line is what the Brain remembers and the
 * Brain never stores other people's words (lib/brain/activity.ts). The body keeps everything.
 *
 * Pure (no React), so tables can build items cheaply and tests can run it with jiti. (Named
 * actionItems, not rowActions: a file differing from RowActions.tsx only in case made macOS
 * resolve "./RowActions" to this one.)
 */

import { buildRowPrompt } from "@/lib/rowPrompt";

export type RowActionValue = string | number | boolean | null | undefined;

export interface RowActionItem {
  /** What kind of row this is, as the user would name the screen: "Keyword research", "News". */
  source: string;
  /** The row's headline: the keyword, the page, the post, the query. */
  title: string;
  /** The row's numbers and facts, in display order. Empty values are skipped. */
  fields?: readonly (readonly [label: string, value: RowActionValue])[];
  /** A link for the row, when it has one. */
  url?: string | null;
  /** A longer description or excerpt (a snippet, a post's text). */
  text?: string | null;
  /** Somebody else's words (news, posts, videos, search results, AI answers) — see above. */
  thirdParty?: boolean;
  /** What Copy puts on the clipboard when the row's use is one thing (a prompt to paste elsewhere). */
  copy?: string | null;
  /** The question Ask AI asks, when the default does not fit the row (a draft, an idea…). */
  question?: string | null;
}

/** A lazily built item: tables pass a function so rows are only described when an action runs. */
export type RowActionSource = RowActionItem | (() => RowActionItem | null);

export const resolveItem = (src: RowActionSource): RowActionItem | null => (typeof src === "function" ? src() : src);

const clean = (v: RowActionValue): string => {
  if (v == null || v === "") return "";
  if (typeof v === "number") return Number.isFinite(v) ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v).replace(/\s+/g, " ").trim();
};

const fieldsOf = (item: RowActionItem): [string, string][] =>
  (item.fields ?? [])
    .map(([label, value]) => [clean(label), clean(value)] as [string, string])
    .filter(([label, value]) => label && value);

const MAX_TEXT = 1200;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Markdown-escape the few characters that would change a note's formatting. */
const md = (s: string) => s.replace(/([\\`*_[\]#<>|])/g, "\\$1");

const safeUrl = (url: string | null | undefined): string | null => {
  const u = String(url ?? "").trim();
  return /^https?:\/\//i.test(u) ? u : null;
};

/** The note the quick note opens with. */
export function rowMarkdown(item: RowActionItem): string {
  const title = clean(item.title) || item.source;
  const url = safeUrl(item.url);
  const lines: string[] = [];
  if (item.thirdParty) {
    lines.push(`Saved from ${md(item.source)}`, "", `**${md(title)}**`);
  } else {
    lines.push(`**${md(title)}**`, "", `_${md(item.source)}_`);
  }
  const fields = fieldsOf(item);
  if (fields.length) {
    lines.push("");
    for (const [label, value] of fields) lines.push(`- ${md(label)}: ${md(value)}`);
  }
  const text = clean(item.text);
  if (text) lines.push("", `> ${md(clip(text, MAX_TEXT))}`);
  // Parentheses and spaces would end a markdown link early; encodeURIComponent leaves ( ) alone.
  const href = url?.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20");
  if (url) lines.push("", `[${md(clip(url.replace(/^https?:\/\//, ""), 80))}](${href})`);
  return lines.join("\n");
}

/** The row as readable plain text (the Ask AI body, and Copy unless the row sets `copy`). */
function plainText(item: RowActionItem): string {
  const lines = [clean(item.title) || item.source];
  for (const [label, value] of fieldsOf(item)) lines.push(`${label}: ${value}`);
  const text = clean(item.text);
  if (text) lines.push("", clip(text, MAX_TEXT));
  const url = safeUrl(item.url);
  if (url) lines.push(url);
  return lines.join("\n");
}

/** What "Copy" puts on the clipboard: readable anywhere it is pasted. */
export function rowPlainText(item: RowActionItem): string {
  const own = clean(item.copy);
  return own ? String(item.copy).trim() : plainText(item);
}

/**
 * The question the mini chat opens with (lib/rowPrompt.ts): somebody else's content is quoted
 * between fences so the Brain can leave it out, and the row is clipped so the question at the
 * end always survives the composer's length limit.
 */
export function rowPrompt(item: RowActionItem): string {
  return buildRowPrompt({
    source: item.source,
    body: plainText(item),
    thirdParty: item.thirdParty,
    question: item.question ?? undefined,
  });
}

/* ------------------------------------------------------------------ the dock */

/** Fired on window; the dock opens the matching panel and sets `detail.handled = true`. */
export const DOCK_REQUEST = "rn:dock-request";

export type DockRequest =
  /** Open the quick note with this markdown (appended to an unsaved draft rather than replacing it). */
  | { kind: "note"; markdown: string }
  /** Open the mini chat with this text in the composer, focused and not sent. */
  | { kind: "chat"; prompt: string };

export type DockRequestDetail = DockRequest & { handled: boolean };

/** Ask the dock to open; false when no dock is listening on this page. */
export function requestDock(req: DockRequest): boolean {
  if (typeof window === "undefined") return false;
  const detail: DockRequestDetail = { ...req, handled: false };
  window.dispatchEvent(new CustomEvent<DockRequestDetail>(DOCK_REQUEST, { detail }));
  return detail.handled;
}
