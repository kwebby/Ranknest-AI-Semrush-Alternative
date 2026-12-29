/**
 * The saved-chat lists (AI chat's history rail, the mini chat's Recent chats): rows of
 * GET /api/history?tool=chat, filtered to the property picked in the header.
 *
 * Every chat is filed in ONE Brain — the property it was first asked about (the history row's
 * `scope`) — so "this property's chats" is a scope match, the same rule the Brain uses. "All
 * properties" lifts the filter for the user who wants an old chat about another site; the
 * header picker stays the only way to change property.
 *
 * Pure, so the tests can check it without the network.
 */

import { cutText } from "./answerText";
import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";

/** A row of GET /api/history?tool=chat. `query` is the conversation's stable id. */
export interface ChatRow {
  id: string;
  query: string;
  title?: string | null;
  subtitle?: string | null;
  createdAt: string;
  /** The Brain it is filed in; "" = General. */
  scope?: string;
}

/** The scope the header's property files new chats in ("" when none is picked). */
export const scopeOfProperty = (siteUrl: string | null | undefined): string => brainScopeOf(siteUrl ?? null);

export function filterChats(rows: readonly ChatRow[], scope: string, all: boolean): ChatRow[] {
  return all ? [...rows] : rows.filter((r) => (r.scope ?? "") === scope);
}

/** The rows of the history list, tolerant of an empty or failed answer. */
export async function loadChatRows(limit?: number, f: typeof fetch = fetch): Promise<ChatRow[]> {
  const res = await f(`/api/history?tool=chat${limit ? `&limit=${limit}` : ""}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { items?: ChatRow[] };
  return (json.items ?? []).filter((r) => r && typeof r.query === "string");
}

/** "kelmio.example" for a scope, using the property's display name when it is one of the user's. */
export function placeName(scope: string, properties: readonly { siteUrl: string; displayName?: string }[]): string {
  const p = scope ? properties.find((prop) => brainScopeOf(prop.siteUrl) === scope) : undefined;
  if (p) return p.displayName || p.siteUrl.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  return scopeLabel(scope);
}

/**
 * Where a chat is filed (its Brain's scope, "" for General) and what to call that place. null until the
 * server has said: a new chat's site is the server's choice, and it can be none (General).
 *
 * `rowScope` is its history row's, once that's loaded. The name is the server's own for the site, not
 * one worked out here: one website can be two of the user's properties, with a name each.
 */
export function chatPlace(
  chat: { conversationId: string | null; saved: boolean; property: string | null },
  rowScope: string | undefined,
  properties: readonly { siteUrl: string; displayName?: string }[],
): { scope: string; name: string } | null {
  if (!chat.conversationId || (rowScope === undefined && !chat.saved)) return null;
  const label = chat.saved ? chat.property : null;
  const named = label ? properties.find((p) => p.displayName === label || p.siteUrl === label) : undefined;
  const scope = rowScope ?? brainScopeOf(named?.siteUrl ?? label);
  return { scope, name: (scope && label) || placeName(scope, properties) };
}

/**
 * The heading a chat goes under, by its last reply, in the user's own time zone: Today, Yesterday,
 * Previous 7 days, then its month ("October", and "October 2025" for another year).
 */
export function dateGroup(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "Earlier";
  // Whole days by the calendar, so a clock change can't move a chat to another day.
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  const days = day(now) - day(at);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 7) return "Previous 7 days";
  return at.toLocaleDateString("en-US", at.getFullYear() === now.getFullYear() ? { month: "long" } : { month: "long", year: "numeric" });
}

/** Rows under their date headings. Newest first, whatever order they came in, so each heading appears once. */
export function groupByDate<T extends { createdAt: string }>(rows: readonly T[], now: Date = new Date()): { label: string; rows: T[] }[] {
  const time = (r: T) => Date.parse(r.createdAt) || 0;
  const groups = new Map<string, T[]>();
  for (const row of [...rows].sort((a, b) => time(b) - time(a))) {
    const label = dateGroup(row.createdAt, now);
    groups.set(label, [...(groups.get(label) ?? []), row]);
  }
  return [...groups].map(([label, list]) => ({ label, rows: list }));
}

/** A chat's age where there's little room: "now", "5m", "3h", "2d", "5w". */
export function shortAge(iso: string, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 28 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

/** "All properties" is remembered per window, like the rail's other view choices. */
export const ALL_PROPERTIES_PREF = "seofy.chat.allProperties";

/* ───────────────────────────── rename and delete ───────────────────────────── */

/** A chat's name as saved: one line, at most 120 characters (the history row's title limit). */
export const cleanChatTitle = (title: string): string => cutText(title.replace(/\s+/g, " ").trim(), 120);

/**
 * Rename a saved chat: read it by its stable id, then save it back with the new title through
 * POST /api/ai/chat/save, which keeps the server's own turns as saved. The save is refused while a
 * run is writing the chat (409 run_active): the run's next save would put the old title back.
 * Resolves to the reason it failed, in words for the user, or null once it is renamed.
 */
export async function renameChat(id: string, title: string, f: typeof fetch = fetch): Promise<string | null> {
  const name = cleanChatTitle(title);
  if (!name) return "A chat needs a name.";
  try {
    const read = await f(`/api/ai/chat/conversation?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (read.status === 404) return "That chat no longer exists.";
    if (!read.ok) return "Couldn't rename the chat. Try again.";
    const { conversation } = (await read.json()) as { conversation?: { id: string; title?: string } };
    if (!conversation?.id) return "Couldn't rename the chat. Try again.";
    const saved = await f("/api/ai/chat/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation: { ...conversation, title: name } }),
    });
    if (saved.status === 409) return "AI chat is still writing this chat's reply. Rename it once the reply is done.";
    return saved.ok ? null : "Couldn't rename the chat. Try again.";
  } catch {
    return "Couldn't rename the chat. Check the app is still running, then try again.";
  }
}

/**
 * Delete a saved chat for good. The server stops its run first (a run still working would save it
 * back), then deletes the row — found by `rowId`, or by the chat's stable id when the row id went
 * stale because the run saved again since the list was read.
 */
export async function deleteChat(id: string, rowId: string | null, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`/api/history/${encodeURIComponent(rowId || id)}?conversation=${encodeURIComponent(id)}`, { method: "DELETE" });
    return res.ok;
  } catch {
    return false;
  }
}

/* ───────────────────────────── search and export ───────────────────────────── */

/** A chat the rail's search found (GET /api/ai/chat/search): its title, or a message, has the words. */
export interface ChatSearchResult {
  /** The conversation's stable id. */
  id: string;
  title: string;
  scope: string;
  createdAt: string;
  matched: "title" | "content";
  /** Around the words, when they were found in a message. */
  snippet?: string;
}

/** How long the rail waits after the last key before it asks the server. */
export const SEARCH_DEBOUNCE_MS = 250;

/**
 * Search saved chats by title and by what was said in them: the header property's chats, or every
 * chat with "All properties". Throws on a failed answer (the rail says so and keeps its title list).
 */
export async function searchChatRows(
  q: string,
  where: { property: string | null; all: boolean },
  opts: { signal?: AbortSignal } = {},
  f: typeof fetch = fetch,
): Promise<ChatSearchResult[]> {
  const params = new URLSearchParams({ q: q.trim().slice(0, 200) });
  if (where.all) params.set("all", "1");
  else params.set("property", where.property ?? "");
  const res = await f(`/api/ai/chat/search?${params}`, { cache: "no-store", signal: opts.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { results?: ChatSearchResult[] };
  return (json.results ?? []).filter((r) => r && typeof r.id === "string");
}

/** The chat as a Markdown download (GET /api/ai/chat/export): what the user saw, nothing hidden. */
export const chatDownloadHref = (id: string): string => `/api/ai/chat/export?id=${encodeURIComponent(id)}`;

/**
 * File the chat in the Library of the property it is about, as a Markdown document. Resolves to
 * the item's page, or to why it failed in words for the user.
 */
export async function exportChatToLibrary(
  id: string,
  f: typeof fetch = fetch,
): Promise<{ ok: true; href: string; title: string } | { ok: false; error: string }> {
  try {
    const res = await f("/api/ai/chat/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    const json = (await res.json().catch(() => ({}))) as { item?: { href?: string; title?: string }; message?: string };
    if (res.status === 404) return { ok: false, error: "That chat no longer exists." };
    if (!res.ok || !json.item?.href) return { ok: false, error: json.message || "Couldn't save the chat to the Library. Try again." };
    return { ok: true, href: json.item.href, title: json.item.title ?? "Chat export" };
  } catch {
    return { ok: false, error: "Couldn't save the chat. Check the app is still running, then try again." };
  }
}
