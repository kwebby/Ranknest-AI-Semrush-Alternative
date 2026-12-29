"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CalendarClock } from "lucide-react";
import { Popover } from "@/components/v2/shell/Popover";
import { openHref } from "./logic";
import { NotificationText, OUTLINE, QUIET } from "./parts";
import { dropNotifications, useNotifications } from "./store";

/**
 * The bell in the tab strip: how many notifications are unread, and the list of them. It's the same
 * list as the strip along the bottom (store.ts), so opening or dismissing one here removes it there too.
 */
export function NotificationBell() {
  const router = useRouter();
  const { items, now } = useNotifications();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const count = items.length;

  /** The button pressed goes with its notification, so the focus moves to the list's title. */
  const drop = (ids: string[]) => {
    title.current?.focus();
    dropNotifications(ids);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        data-bell
        aria-label={count ? `Notifications, ${count} new` : "Notifications"}
        title="Notifications"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className="wb-ibtn"
      >
        <Bell aria-hidden className="size-4" />
        {count > 0 && (
          <span aria-hidden className="absolute top-0 right-0 min-w-3.5 rounded-full bg-acc px-[3px] text-center text-[9px] leading-[14px] font-semibold text-on-acc">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="below-end" width={360} label="Notifications" kind="panel" id={id}>
        <div className="flex min-h-11 flex-none items-center justify-between gap-2 border-b border-line py-1.5 pr-2 pl-4">
          <h2 ref={title} tabIndex={-1} className="text-xs font-semibold outline-none">
            Notifications
          </h2>
          {count > 0 && (
            <button type="button" onClick={() => drop(items.map((n) => n.id))} className={QUIET}>
              {count > 1 ? `Dismiss all (${count})` : "Dismiss"}
            </button>
          )}
        </div>
        {count === 0 ? (
          <p className="px-5 py-8 text-center leading-[18px] text-ink2">You&apos;re up to date. Reminders and finished scheduled tasks appear here.</p>
        ) : (
          <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {items.map((n) => {
              const href = openHref(n);
              return (
                <li key={n.id} className="flex flex-col gap-1 px-4 py-2.5">
                  <NotificationText n={n} now={now} />
                  <div className="flex gap-1.5 pt-0.5">
                    {href && (
                      <button
                        type="button"
                        aria-label={`Open: ${n.title}`}
                        onClick={() => {
                          setOpen(false);
                          button.current?.focus();
                          dropNotifications([n.id]);
                          router.push(href);
                        }}
                        className={OUTLINE}
                      >
                        Open
                      </button>
                    )}
                    <button type="button" aria-label={`Dismiss: ${n.title}`} onClick={() => drop([n.id])} className={QUIET}>
                      Dismiss
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <Link
          href="/settings/schedules"
          prefetch={false}
          onClick={() => {
            setOpen(false);
            button.current?.focus();
          }}
          className="wb-item rounded-none border-t border-line px-4 py-2.5"
        >
          <CalendarClock aria-hidden className="size-4 text-ink2" />
          Schedules &amp; reminders
        </Link>
      </Popover>
    </>
  );
}
