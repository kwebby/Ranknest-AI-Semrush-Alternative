"use client";

import { useEffect, useRef, type RefObject } from "react";

const CONTROLS =
  'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Makes `box` behave like a dialog while it's open, as components/ui/ConfirmDialog does: it takes the
 * focus, Tab stays inside, Escape closes it, and the focus goes back where it was when it closes.
 *
 * `onClose`: leave it out for a dialog that Escape must not close. `first`: what to focus, otherwise
 * the box itself. `active`: false while another dialog is open on top of this one.
 */
export function useModal(box: RefObject<HTMLElement | null>, { onClose, first, active = true }: { onClose?: () => void; first?: RefObject<HTMLElement | null>; active?: boolean } = {}): void {
  const latest = useRef({ onClose, active });
  useEffect(() => {
    latest.current = { onClose, active };
  });

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (first?.current ?? box.current)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const el = box.current;
      if (!el || !latest.current.active) return;
      if (e.key === "Escape" && !e.defaultPrevented) {
        latest.current.onClose?.();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(CONTROLS)).filter((i) => i.getClientRects().length);
      const now = document.activeElement;
      const start = items[0] ?? el;
      const end = items.at(-1) ?? el;
      if (!now || !el.contains(now)) {
        e.preventDefault();
        (e.shiftKey ? end : start).focus();
      } else if (e.shiftKey && (now === start || now === el)) {
        e.preventDefault();
        end.focus();
      } else if (!e.shiftKey && now === end) {
        e.preventDefault();
        start.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
    // Once, when it opens: the refs never change, and the rest is read when it's needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
