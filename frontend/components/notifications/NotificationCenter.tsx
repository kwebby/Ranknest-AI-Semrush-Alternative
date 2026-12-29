"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { NotificationRecord, NotificationsResponse } from "@/lib/schedule/types";
import { freshForSystem, openHref, permissionStep, pollDelay, stackOf, systemText, type PermissionState } from "./logic";
import { NotificationText, OUTLINE, PRIMARY } from "./parts";
import { dropNotifications, showNotifications, useNotifications } from "./store";

/**
 * The app's notification layer, mounted once in the app shell: reminders that came due and
 * scheduled tasks that finished (lib/schedule/ticker writes them; GET /api/notifications serves the
 * due, unread ones).
 *
 * It polls every minute (and when the window regains focus), backing off to five minutes while the
 * server does not answer. The newest notification shows in a strip along the bottom, the rest
 * counted, with Open (its in-app page) and Dismiss; either marks it read on the
 * server, so it does not come back on the next poll or in another window. Each one is also shown
 * once as a system notification through the browser's Notification API:
 * permission is asked once, the first time there is something to show, and
 * a "no" is never asked again — Settings → Schedules & reminders has the button to allow it later.
 * Ids already shown that way are remembered in localStorage, so a reload never repeats one.
 *
 * The strip has a place of its own in the shell instead of floating over the page. Every edge of
 * some page has buttons on it, so a floating one always covered something. While it shows,
 * `--notify-h` (on <html>) is its height, and everything above it makes room: the page, its details
 * panel, the toolbar, the corner buttons, the Dock's panels and full-window pages (shell.css). It
 * grows upwards from the bottom, so the top of the page doesn't move. It's always 56 px tall, however
 * many notifications there are: Dismiss stays in one place and moves on to the next one, or Dismiss
 * all clears them. Dialogs cover it, as they cover the page.
 *
 * Screen readers hear up to three as they arrive (errors at once), as before. The ones not on screen
 * are in the same live region, hidden. The text fades in only where motion is welcome.
 *
 * The bell in the tab strip (NotificationBell) lists them all, with their full text (store.ts).
 */

/** The strip's height in px (`.wb-notify` in shell.css uses it). */
const STRIP_H = 56;
const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const SHOWN_KEY = "ranknest.notifications.systemShown";
const ASKED_KEY = "ranknest.notifications.permissionAsked";

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or full storage: the worst case is a repeated system notification */
  }
};

/** The browser's notification permission, or "unsupported" (no API in this window). */
export function notificationPermission(): PermissionState {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return window.Notification.permission as PermissionState;
}

/** Ask for the permission (from a click, ideally). Resolves to the answer; never throws. */
export async function requestNotificationPermission(): Promise<PermissionState> {
  if (notificationPermission() === "unsupported") return "unsupported";
  writeJson(ASKED_KEY, true);
  try {
    return (await window.Notification.requestPermission()) as PermissionState;
  } catch {
    return notificationPermission();
  }
}

export function NotificationCenter() {
  const router = useRouter();
  const { items, now } = useNotifications();
  const strip = useRef<HTMLElement>(null);
  const failures = useRef(0);
  /** The latest check. The window getting focus starts one while another may still be waiting for its reply. */
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef<(n: NotificationRecord) => void>(() => undefined);

  const showSystem = useCallback(async (list: NotificationRecord[]) => {
    const permission = notificationPermission();
    if (permission === "unsupported" || !list.length) return;
    const { notify, shown } = freshForSystem(list, readJson<string[]>(SHOWN_KEY, []));
    if (!notify.length) return;
    let step = permissionStep(permission, readJson<boolean>(ASKED_KEY, false));
    if (step === "ask") step = (await requestNotificationPermission()) === "granted" ? "show" : "skip";
    // Remembered either way: a notification that could not be shown as a system one is not retried.
    writeJson(SHOWN_KEY, shown);
    if (step !== "show") return;
    for (const n of notify) {
      try {
        const { title, body } = systemText(n);
        const sys = new window.Notification(title, { body, tag: `ranknest-${n.id}` });
        sys.onclick = () => {
          window.focus();
          openRef.current(n);
          sys.close();
        };
      } catch {
        /* a platform that refuses here still has the toast */
      }
    }
  }, []);

  const poll = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const mine = ++latest.current;
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as NotificationsResponse;
      // A newer check has the newer list, and sets the next timer.
      if (mine !== latest.current) return;
      failures.current = 0;
      void showSystem(showNotifications(data.notifications ?? []));
    } catch {
      if (mine !== latest.current) return;
      failures.current += 1;
    }
    timer.current = setTimeout(() => void poll(), pollDelay(failures.current));
  }, [showSystem]);

  useEffect(() => {
    // A moment after the shell paints, then every minute.
    timer.current = setTimeout(() => void poll(), 1500);
    const onFocus = () => void poll();
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  const open = useCallback(
    (n: NotificationRecord) => {
      dropNotifications([n.id]);
      const href = openHref(n);
      if (href) router.push(href);
    },
    [router],
  );
  openRef.current = open;

  const showing = items.length > 0;
  useSyncEffect(() => {
    if (!showing) return;
    const root = document.documentElement.style;
    root.setProperty("--notify-h", `${STRIP_H}px`);
    return () => void root.removeProperty("--notify-h");
  }, [showing]);

  if (!showing) return null;
  const { visible } = stackOf(items);
  const [first, ...others] = visible;
  const href = openHref(first);

  /** Dismisses these. When that empties the strip, its buttons go too, so the focus moves to the bell. */
  const dismiss = (ids: string[]) => {
    const toBell = ids.length === items.length && strip.current?.contains(document.activeElement);
    dropNotifications(ids);
    // A page that fills the window covers the bell.
    if (toBell && !document.querySelector("[data-covers]")) document.querySelector<HTMLElement>("[data-bell]")?.focus();
  };

  // Dismiss stays under the focus, so holding Enter would dismiss every notification, unread.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat && e.key === "Enter") e.preventDefault();
  };

  return (
    <section ref={strip} aria-label="New notifications" onKeyDown={onKeyDown} className="wb-notify print:hidden">
      <div aria-live="polite" className="relative min-w-0 flex-1">
        <Notice key={first.id} n={first} now={now} />
        {others.map((n) => (
          <div key={n.id} role={n.tone === "error" ? "alert" : "status"} className="sr-only">
            <NotificationText n={n} now={now} />
          </div>
        ))}
      </div>
      {items.length > 1 && (
        <>
          <span className="shrink-0 rounded border border-line2 px-1.5 py-px text-[11px] text-ink2">{items.length - 1} more</span>
          <button type="button" onClick={() => dismiss(items.map((n) => n.id))} className={`${OUTLINE} shrink-0`}>
            Dismiss all ({items.length})
          </button>
        </>
      )}
      {href && (
        <button type="button" aria-label={`Open: ${first.title}`} onClick={() => open(first)} className={`${PRIMARY} shrink-0`}>
          Open
        </button>
      )}
      <button type="button" aria-label={`Dismiss: ${first.title}`} onClick={() => dismiss([first.id])} className={`${OUTLINE} shrink-0`}>
        Dismiss
      </button>
    </section>
  );
}

/** The notification on screen: what it is, then its title and text on two lines. Hover for all of it. */
function Notice({ n, now }: { n: NotificationRecord; now: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div
      role={n.tone === "error" ? "alert" : "status"}
      title={n.body ? `${n.title}\n${n.body}` : n.title}
      className={`motion-safe:transition-opacity motion-safe:duration-200 ${shown ? "opacity-100" : "opacity-0"}`}
      data-notification={n.id}
    >
      <NotificationText n={n} now={now} compact />
    </div>
  );
}
