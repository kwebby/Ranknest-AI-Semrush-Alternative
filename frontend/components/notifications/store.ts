import { useSyncExternalStore } from "react";
import type { NotificationRecord } from "@/lib/schedule/types";
import { visibleNotifications } from "./logic";

/**
 * The due, unread notifications, shared by the strip along the bottom (NotificationCenter, which also
 * does the polling) and the bell in the tab strip. Opening or dismissing one in either place removes it from
 * both and marks it read on the server.
 */

export interface NotificationsState {
  items: readonly NotificationRecord[];
  /** When the list was last read, for "5 min ago". */
  now: number;
}

const START: NotificationsState = { items: [], now: 0 };
let state = START;
const listeners = new Set<() => void>();
/** Dismissed here, though the server's list may not show it yet. */
const dismissed = new Set<string>();

function set(next: Partial<NotificationsState>): void {
  state = { ...state, ...next };
  for (const tell of [...listeners]) tell();
}

/** A new list from the server. Returns what's on screen now. */
export function showNotifications(list: readonly NotificationRecord[]): NotificationRecord[] {
  const items = visibleNotifications(list, dismissed);
  set({ items, now: Date.now() });
  return items;
}

/** Opened or dismissed: gone from the strip and the bell, and read on the server. */
export function dropNotifications(ids: readonly string[]): void {
  if (!ids.length) return;
  for (const id of ids) dismissed.add(id);
  set({ items: state.items.filter((n) => !dismissed.has(n.id)) });
  void fetch("/api/notifications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "read", ids }),
  }).catch(() => undefined);
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const read = () => state;
const readServer = () => START;

export function useNotifications(): NotificationsState {
  return useSyncExternalStore(subscribe, read, readServer);
}
