"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft } from "lucide-react";
import { isDayKey } from "@/lib/planner/types";
import { useFocusTrap } from "./useFocusTrap";

/**
 * The planner's right-click menu, and the one dialog the board needs (the two-way question a
 * document card asks before it goes).
 *
 * The menu is presentational: the board builds the entries for what was clicked — the board
 * itself ("Add here…", "Open Thursday 24"), one item, a selection or a connector — and this
 * renders them with the keyboard behaviour a menu should have: the first item is focused, the
 * arrow keys move, Enter picks — or the letter an item shows — and Escape or a click anywhere
 * else closes.
 *
 * "Move to date…" turns the menu into a small date form in place, rather than opening a second
 * surface on top of it.
 */

export type MenuEntry =
  | {
      kind: "item";
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { kind: "divider" }
  | { kind: "heading"; label: string }
  | {
      kind: "date";
      label: string;
      icon?: ReactNode;
      /** "YYYY-MM-DD" the field starts on. */
      initial: string;
      submitLabel: (day: string) => string;
      onSubmit: (day: string) => void;
    }
  | {
      /** A row of icon buttons (align). */
      kind: "row";
      label: string;
      items: { label: string; icon: ReactNode; disabled?: boolean; onSelect: () => void }[];
    };

// The menu focuses its first item as it opens, so focus is a fill, plus an outline when the keyboard put it there.
const ITEM =
  "rn-pop-item gap-2.5 focus:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:bg-transparent disabled:opacity-45 [&_svg]:size-4";
const ICON = "flex h-4 w-4 shrink-0 items-center justify-center";

export function PlannerMenu({
  x,
  y,
  entries,
  label,
  onClose,
}: {
  x: number;
  y: number;
  entries: MenuEntry[];
  /** What the menu is for, for screen readers ("Board", "Note"). */
  label: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // What had the focus before the menu: Escape and Tab give it back (an entry moves it where it needs it).
  const opener = useRef<Element | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [dateEntry, setDateEntry] = useState<Extract<MenuEntry, { kind: "date" }> | null>(null);
  const [day, setDay] = useState("");

  // Keep the whole menu on screen: measure, then nudge left/up from the pointer when it would spill.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    // The quick note and AI chat buttons are over the board in the bottom right corner.
    const below = left + width > window.innerWidth - 104 ? 64 : margin;
    setPos({ left, top: Math.max(margin, Math.min(y, window.innerHeight - height - below)) });
  }, [x, y, dateEntry]);

  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) opener.current = document.activeElement;
    const first = ref.current?.querySelector<HTMLElement>(dateEntry ? "input" : '[role="menuitem"]:not(:disabled)');
    first?.focus();
  }, [dateEntry]);

  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);

  const dismiss = () => {
    const back = opener.current;
    onClose();
    if (back instanceof HTMLElement && back.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (dateEntry) setDateEntry(null);
      else dismiss();
      return;
    }
    if (e.key === "Tab" && !dateEntry) {
      e.preventDefault();
      dismiss();
      return;
    }
    if (dateEntry) return;
    // The key an item shows picks it ("N" for Note), so "Create here" is one drop and one key.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const key = e.key.toLowerCase();
      const hit = entries.find((en) => en.kind === "item" && !en.disabled && en.shortcut?.toLowerCase() === key);
      if (hit?.kind === "item") {
        e.preventDefault();
        pick(hit.onSelect)();
        return;
      }
    }
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = (at + 1) % items.length;
    else if (e.key === "ArrowUp") next = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next >= 0) {
      e.preventDefault();
      items[next].focus();
    }
  };

  const pick = (fn: () => void) => () => {
    onClose();
    fn();
  };

  return (
    <>
      <div
        aria-hidden
        className="fixed inset-0 z-[74]"
        onPointerDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        className="rn-pop fixed z-[75] max-h-[calc(100dvh-16px)] w-[244px] overflow-y-auto p-[5px]"
        style={pos}
      >
        {dateEntry ? (
          <form
            className="flex flex-col gap-2 p-[5px]"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isDayKey(day)) return;
              onClose();
              dateEntry.onSubmit(day);
            }}
          >
            <button
              type="button"
              onClick={() => setDateEntry(null)}
              className="inline-flex items-center gap-[5px] self-start rounded py-0.5 text-xs font-medium text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
            >
              <ArrowLeft aria-hidden className="h-[13px] w-[13px]" /> {dateEntry.label.replace(/…$/, "")}
            </button>
            <input
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value)}
              aria-label="Day"
              className="rn-in"
            />
            <button
              type="submit"
              disabled={!isDayKey(day)}
              className="rn-btn rn-btn-pri w-full"
            >
              {isDayKey(day) ? dateEntry.submitLabel(day) : "Pick a day"}
            </button>
          </form>
        ) : (
          entries.map((entry, i) => {
            if (entry.kind === "divider") return <div key={i} role="separator" className="my-1 h-px shrink-0 bg-line" />;
            if (entry.kind === "heading") {
              return (
                <div key={i} className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium leading-4 text-ink3">
                  {entry.label}
                </div>
              );
            }
            if (entry.kind === "row") {
              return (
                <div key={i} className="flex shrink-0 items-center gap-px p-[3px]" role="group" aria-label={entry.label}>
                  {entry.items.map((it) => (
                    <button
                      key={it.label}
                      type="button"
                      role="menuitem"
                      title={it.label}
                      aria-label={it.label}
                      disabled={it.disabled}
                      onClick={pick(it.onSelect)}
                      className={`${ITEM} h-8 min-w-0 flex-1 justify-center p-0`}
                    >
                      {it.icon}
                    </button>
                  ))}
                </div>
              );
            }
            if (entry.kind === "date") {
              return (
                <button
                  key={i}
                  type="button"
                  role="menuitem"
                  className={ITEM}
                  onClick={() => {
                    setDay(entry.initial);
                    setDateEntry(entry);
                  }}
                >
                  <span className={ICON}>{entry.icon}</span>
                  <span className="flex-1">{entry.label}</span>
                </button>
              );
            }
            return (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={entry.disabled}
                onClick={pick(entry.onSelect)}
                className={ITEM}
              >
                <span className={`${ICON} ${entry.danger ? "text-bad" : ""}`}>{entry.icon}</span>
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.shortcut && (
                  <kbd className="shrink-0 font-sans text-[11px] text-ink3">{entry.shortcut}</kbd>
                )}
              </button>
            );
          })
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ the question dialog */

export interface DialogChoice {
  label: string;
  tone?: "default" | "danger";
  onSelect: () => void;
}

/**
 * A modal question with Cancel first — Cancel is focused, and Escape or a click on the scrim
 * answers Cancel, so a reflexive Enter never lands on the destructive choice. Tab stays inside.
 *
 * Not ConfirmDialog: this question has two answers besides Cancel. Like it, it's on layer 98, over
 * the quick note and AI chat buttons. It's drawn at the end of <body> to get there, because
 * everything inside the planner is under them.
 */
export function ChoiceDialog({
  title,
  detail,
  choices,
  onCancel,
}: {
  title: string;
  detail?: ReactNode;
  choices: DialogChoice[];
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const detailId = useId();
  useFocusTrap(boxRef);
  useEffect(() => cancelRef.current?.focus(), []);
  return createPortal(
    <div
      className="rn-scrim z-[98] flex items-center justify-center p-4"
      role="presentation"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detail ? detailId : undefined}
        tabIndex={-1}
        className="rn-dialog max-h-full w-full max-w-[460px] overflow-y-auto p-5 focus:outline-none"
      >
        <h2 id={titleId} className="text-[14px] font-semibold leading-5 text-ink [overflow-wrap:anywhere]">
          {title}
        </h2>
        {detail && (
          <div id={detailId} className="mt-2 text-xs leading-[19px] text-ink2">
            {detail}
          </div>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rn-btn"
          >
            Cancel
          </button>
          {choices.map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={c.onSelect}
              className={`rn-btn ${c.tone === "danger" ? "rn-btn-danger" : ""}`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
