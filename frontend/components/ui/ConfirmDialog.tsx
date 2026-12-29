"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

/**
 * Confirmation for anything the user cannot undo by clicking again.
 *
 * One dialog for the whole app, because the bar for "ask first" should be the same everywhere:
 * if it removes data, it asks, and `detail` names what goes ("128 audit runs · 340 MB. This
 * can't be undone." lands very differently from "Are you sure?"). X Master and Settings each
 * had their own copy; both kits now re-export this one.
 *
 * Cancel comes first, is styled as the calm option and takes focus on open, so a reflexive
 * Enter or double-click never lands on the destructive button.
 *
 * It behaves as the modal it announces: Tab stays inside (it renders inline, so the next
 * control in the DOM is often a live setting behind the overlay), Escape and the backdrop
 * cancel unless it is busy, and closing hands focus back to whatever opened it. Cancel is
 * focused once, on open: callers pass inline `onCancel` arrows, and a parent re-render must
 * not pull focus off the confirm button.
 *
 * Render it at page level, not inside a card that transforms on hover, or `fixed` positions
 * against that card instead of the window.
 *
 * Its layer, z-98, sits over the Dock (z-95, components/minichat/frame.ts): below it, the dock's
 * + and assistant buttons stayed bright and clickable over the dimmed page, and the mini chat
 * could open over a pending delete. Covered, the dock also leaves ⌘J alone (Dock's dockCovered).
 * It stays under the command palette (z-100) and onboarding (z-200), which open over anything.
 */
export function ConfirmDialog({
  title,
  detail,
  confirmLabel = "Delete",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  /** The real cost, in plain words. */
  detail?: ReactNode;
  confirmLabel?: string;
  /** "danger" for anything destructive; "primary" for a confirmation that removes nothing. */
  tone?: "danger" | "primary";
  /** While the action runs: the confirm button spins, and nothing can cancel half-way. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Extra controls (e.g. a "Back up first" checkbox) between the detail and the buttons. */
  children?: ReactNode;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const detailId = useId();
  // The latest props for the listeners below, which are registered once.
  const latest = useRef({ busy, onCancel });
  useEffect(() => {
    latest.current = { busy, onCancel };
  });

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const node = dialogRef.current;
      if (!node) return;
      if (e.key === "Escape") {
        if (!latest.current.busy) latest.current.onCancel();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(
        node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      const active = document.activeElement;
      if (!items.length) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // Focus outside (e.g. on <body> after the focused button went busy): bring it back in.
      if (!active || !node.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous && previous.isConnected) previous.focus();
    };
  }, []);

  const confirmCls = tone === "danger" ? "rn-btn-danger" : "rn-btn-pri";

  return (
    <div
      className="rn-scrim z-[98] flex items-center justify-center p-4"
      role="presentation"
      onClick={() => !busy && onCancel()}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detail ? detailId : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="rn-dialog max-h-full w-full max-w-md overflow-y-auto p-5 focus:outline-none"
      >
        <h2 id={titleId} className="text-[14px] font-semibold leading-5 text-ink">
          {title}
        </h2>
        {detail && (
          <div id={detailId} className="mt-2 text-xs leading-[18px] text-ink2 [overflow-wrap:anywhere]">
            {detail}
          </div>
        )}
        {children && <div className="mt-3">{children}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rn-btn"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
            className={`rn-btn ${confirmCls}`}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
