"use client";

import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";

/**
 * A menu in AI Flow, or a small panel: content formats, the property, the right-click menu, emoji and
 * the shortcuts. You position it.
 *
 * - Opening it moves the focus to the chosen item (`aria-checked="true"`), or to the first one.
 * - In a menu, the arrow keys, Home and End move between the items.
 * - Escape or Tab closes it, and so does pressing anything outside. Escape gives the focus back.
 * - A press on an element marked `data-menu-host` (the button that opens it) isn't outside, so the
 *   button can close it too. Nor is a press on `data-menu-scrim`: that backdrop closes the menu on the
 *   click, so the same press can't also reach the canvas under it.
 */
export function Menu({
  label,
  onClose,
  role = "menu",
  className = "",
  style,
  children,
}: {
  label: string;
  onClose: () => void;
  /** "dialog" for anything that isn't a list of choices: Tab then moves through it. */
  role?: "menu" | "dialog";
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = ref.current;
    (box?.querySelector<HTMLElement>("[aria-checked='true']") ?? box?.querySelector<HTMLElement>("button:not([disabled])") ?? box)?.focus({ preventScroll: true });

    const onPress = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (box?.contains(target) || target?.closest("[data-menu-scrim]") || target?.closest("[data-menu-host]")?.contains(box)) return;
      latest.current();
    };
    // Caught before the canvas's own Escape, which would also change the tool.
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    document.addEventListener("pointerdown", onPress, true);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onEscape, true);
      // Only if nothing else has taken the focus: picking an item may have moved it on purpose.
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || box?.contains(now))) opener.focus({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed here are the menu's: never a canvas shortcut, and never Delete on the selected card.
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    if (role !== "menu") return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role^='menuitem']:not([disabled])")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at <= 0 ? items.length : at) - 1, Home: 0, End: items.length - 1 }[e.key];
    if (e.key === "Tab") latest.current();
    if (to === undefined || !items.length) return;
    e.preventDefault();
    items[to]?.focus();
  };

  return (
    <div
      ref={ref}
      role={role}
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={`nokey nodrag nopan nowheel rn-pop focus:outline-none ${className}`}
      style={style}
    >
      {children}
    </div>
  );
}

/** One choice in a Menu: a name, an optional note on the right, and a tick when it's the current one. */
export function MenuChoice({ on, label, note, icon, onPick }: { on: boolean; label: string; note?: string; icon?: ReactNode; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} onClick={onPick} className="rn-pop-item shrink-0">
      {icon}
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
      {note && <span className="shrink-0 text-[11px] text-ink3">{note}</span>}
      {on && <Check aria-hidden className="text-acc-ink" />}
    </button>
  );
}
