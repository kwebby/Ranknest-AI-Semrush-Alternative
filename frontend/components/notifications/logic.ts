/**
 * The notification layer's decisions, kept pure so they are tested without a browser
 * (components/notifications/__tests__): which notifications are on screen, which get a system
 * notification, when to ask for the permission, how long to wait before the next poll, and the
 * words a toast and a system notification use.
 *
 * Client-safe.
 */

import { isAppPath } from "@/lib/http/appPath";
import type { NotificationRecord } from "@/lib/schedule/types";

/** How many screen readers hear as they arrive. The newest is on screen and the rest are counted ("2 more"). */
export const MAX_VISIBLE = 3;
/** Poll interval while the server answers. */
export const POLL_MS = 60_000;
/** The longest wait after repeated failures (the app is still starting, the database is busy). */
export const MAX_POLL_MS = 5 * 60_000;
/** Ids remembered as already shown as a system notification (oldest forgotten first). */
export const SHOWN_CAP = 200;

/**
 * What is on screen: the server's due and unread list (it is the truth — something read in another
 * window goes), minus what the user dismissed here and the server has not heard about yet,
 * newest first.
 */
export function visibleNotifications(incoming: readonly NotificationRecord[], dismissed: ReadonlySet<string>): NotificationRecord[] {
  const seen = new Set<string>();
  return incoming
    .filter((n) => !n.readAt && !dismissed.has(n.id) && !seen.has(n.id) && seen.add(n.id))
    .sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** The stack: at most `max` toasts, and how many more there are. */
export function stackOf<T>(list: readonly T[], max = MAX_VISIBLE): { visible: T[]; hidden: number } {
  return { visible: list.slice(0, max), hidden: Math.max(0, list.length - max) };
}

/**
 * The notifications that still need a system notification (never shown as one in this browser),
 * and the remembered ids afterwards — bounded, newest kept, so a reload never repeats one.
 */
export function freshForSystem(list: readonly NotificationRecord[], shown: readonly string[], cap = SHOWN_CAP): { notify: NotificationRecord[]; shown: string[] } {
  const known = new Set(shown);
  const notify = list.filter((n) => !known.has(n.id));
  const next = [...shown.filter((id) => !notify.some((n) => n.id === id)), ...notify.map((n) => n.id)];
  return { notify, shown: next.slice(Math.max(0, next.length - cap)) };
}

export type PermissionState = "default" | "granted" | "denied" | "unsupported";

/**
 * Show it (granted), ask once (never asked, still "default"), or skip (denied, unsupported, or
 * asked before and the user closed the prompt): a declined permission is never asked again.
 */
export function permissionStep(permission: PermissionState, askedBefore: boolean): "show" | "ask" | "skip" {
  if (permission === "granted") return "show";
  if (permission === "default" && !askedBefore) return "ask";
  return "skip";
}

/** The next poll's delay: a minute, doubling after each failure in a row, at most five minutes. */
export function pollDelay(failures: number): number {
  return Math.min(MAX_POLL_MS, POLL_MS * 2 ** Math.max(0, Math.min(10, failures)));
}

/** The link "Open" goes to, only when it is an in-app path. */
export const openHref = (n: Pick<NotificationRecord, "href">): string | null => (isAppPath(n.href) ? n.href : null);

/** "just now", "4 min ago", "2 h ago", "3 days ago". */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86_400);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** The small label above a toast's title: "Reminder", "Scheduled task", "Scheduled task failed". */
export function kindLabel(n: Pick<NotificationRecord, "kind" | "tone">): string {
  if (n.kind === "reminder") return "Reminder";
  return n.tone === "error" ? "Scheduled task failed" : "Scheduled task";
}

/** A system notification's words: what it is, then what it says. */
export function systemText(n: Pick<NotificationRecord, "kind" | "tone" | "title" | "body">): { title: string; body: string } {
  const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  if (n.kind === "reminder") return { title: "Reminder — RanknestAI", body: clip(n.title, 180) };
  return { title: clip(n.title, 80), body: clip(n.body, 180) };
}
