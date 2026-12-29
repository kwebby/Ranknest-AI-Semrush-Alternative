"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * The app shell's one popover: menus (property, account, New, a collapsed sidebar group) and the
 * notifications list. It's drawn at the end of <body>, so no scrolling box can cut it off.
 *
 * - Opening a menu moves focus to its chosen item (`[aria-checked="true"]`), or to the first one.
 *   Opening a panel moves focus to the panel itself, so a repeated Enter can't press a button in it.
 * - Escape closes it and puts focus back on its button.
 * - `menu`: the arrow keys, Home and End move between the items, typing a letter jumps to the next one
 *   that starts with it, and Tab closes the menu and goes on from its button.
 * - `panel`: Tab moves through it, then on from its button.
 * - Pressing or focusing anything outside closes it and leaves focus there.
 *
 * Items are `role="menuitem"` or `"menuitemradio"` elements, styled with `wb-item`.
 */

type Placement = "below-start" | "below-end" | "above-end" | "right-start";

const ITEMS = '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const EDGE = 8;

/** An item's own words, without hidden parts (a site icon holds the site's first letter). */
function itemName(el: HTMLElement): string {
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let name = "";
  while (texts.nextNode()) if (!texts.currentNode.parentElement?.closest("[aria-hidden]")) name += texts.currentNode.nodeValue ?? "";
  return name.trim().toLowerCase();
}

export function Popover({
  open,
  onClose,
  anchor,
  placement,
  label,
  kind = "menu",
  width,
  gap = 6,
  id,
  className = "",
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The button that opens it. */
  anchor: RefObject<HTMLElement | null>;
  placement: Placement;
  label: string;
  kind?: "menu" | "panel";
  width: number;
  gap?: number;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useLayoutEffect(() => {
    if (!open) {
      setAt(null);
      return;
    }
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      if (!a) return;
      const [vw, vh] = [window.innerWidth, window.innerHeight];
      const w = Math.min(width, vw - EDGE * 2);
      const wanted = placement === "right-start" ? a.right + gap : placement === "below-start" ? a.left : a.right - w;
      const left = Math.max(EDGE, Math.min(wanted, vw - w - EDGE));
      if (placement === "above-end") {
        const bottom = vh - a.top + gap;
        setAt({ left, width: w, bottom, maxHeight: vh - bottom - EDGE });
        return;
      }
      const height = box.current?.scrollHeight ?? 0;
      const top = placement === "right-start" ? Math.max(EDGE, Math.min(a.top, vh - height - EDGE)) : a.bottom + gap;
      setAt({ left, width: w, top, maxHeight: vh - top - EDGE });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, anchor, placement, width, gap]);

  const placed = open && at !== null;
  useEffect(() => {
    if (!placed) return;
    const first = kind === "menu" ? (box.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? box.current?.querySelector<HTMLElement>(ITEMS)) : null;
    (first ?? box.current)?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "nearest" });

    const outside = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Node) || box.current?.contains(t) || anchor.current?.contains(t)) return;
      close.current();
    };
    // Focus that lands on the document itself (the focused item was removed) isn't a move elsewhere.
    const focusOutside = (e: FocusEvent) => {
      if (e.target !== document.body && e.target !== document.documentElement) outside(e);
    };
    // The focus may not be inside, after a click on plain text for example.
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
      anchor.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusOutside);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusOutside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [placed, kind, anchor]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = Array.from(box.current?.querySelectorAll<HTMLElement>(kind === "menu" ? ITEMS : FOCUSABLE) ?? []).filter((el) => el.getClientRects().length);
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Tab") {
      // It's drawn at the end of the page, so Tab has to go on from its button.
      const leaves = kind === "menu" || !list.length || (e.shiftKey ? i <= 0 : i === list.length - 1);
      if (!leaves) return;
      if (e.shiftKey) e.preventDefault();
      anchor.current?.focus();
      onClose();
      return;
    }
    if (kind !== "menu" || !list.length || e.metaKey || e.ctrlKey || e.altKey) return;
    const last = list.length - 1;
    let to = -1;
    if (e.key === "ArrowDown") to = i >= last ? 0 : i + 1;
    else if (e.key === "ArrowUp") to = i <= 0 ? last : i - 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = last;
    else if (e.key.length === 1 && e.key !== " ") {
      const letter = e.key.toLowerCase();
      to = list.findIndex((el, n) => n > i && itemName(el).startsWith(letter));
      if (to < 0) to = list.findIndex((el) => itemName(el).startsWith(letter));
    }
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    list[to].focus();
  };

  return createPortal(
    <div
      ref={box}
      id={id}
      role={kind === "menu" ? "menu" : "dialog"}
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={at ?? { left: 0, top: 0, width, visibility: "hidden" }}
      className={`fixed z-[97] flex flex-col overflow-y-auto rounded-[10px] border border-line2 bg-panel text-xs text-ink shadow-[var(--shadow)] outline-none print:hidden ${kind === "menu" ? "p-1.5" : ""} ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}

/** Closes a popover after one of its items was used, and puts focus back on its button. */
export function closeAndReturn(close: () => void, anchor: RefObject<HTMLElement | null>): void {
  close();
  anchor.current?.focus();
}
