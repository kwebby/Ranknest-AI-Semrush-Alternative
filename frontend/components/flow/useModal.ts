"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Makes a dialog behave like one: focus moves into it, Tab stays inside, Escape closes it, and focus
 * goes back where it was when it closes (as ConfirmDialog does). Give the box `tabIndex={-1}`. To start in
 * one of its fields, put `data-autofocus` on that field.
 */
export function useModal(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const latest = useRef(onClose);
  // Read once, while the dialog is first drawn: in development React runs the effect below twice.
  const [previous] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    // Without a field to start in, the box itself: Tab then reaches its first control.
    (ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (!node) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        latest.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(node.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      // Focus on the box itself (as it opens) or outside it: Tab goes to its first control, Shift+Tab its last.
      if (!active || !node.contains(active) || active === node) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [ref, previous]);
}
