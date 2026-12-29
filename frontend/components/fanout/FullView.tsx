"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";

/**
 * A map or chart of Query Fan-Out over the whole window, for when it holds more searches and sites than its
 * place on the page shows. The page's own view stays as it is underneath; this is the same view, bigger.
 *
 * It's a dialog: focus moves into it (to the map, a list's card or the matrix's cell), Tab stays inside it, Escape or Close
 * shuts it, and focus goes back to the button that opened it. It sits above the app's sidebar, tabs and
 * toolbar, and stops above the notification strip when there is one.
 */

/** The button beside a map's zoom buttons that opens it full screen. */
export function FullScreenButton({ what, onOpen, buttonRef }: { what: string; onOpen: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={buttonRef} type="button" aria-label={`Show ${what} full screen`} title="Full screen" onClick={onOpen} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
      <Maximize2 aria-hidden />
    </button>
  );
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function FullView({ title, note, opener, onClose, children }: { title: string; /** A line under the title, such as the map's key. */ note?: ReactNode; /** Where focus goes back to. */ opener?: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  const close = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    // Focus moves in at once, to Close. Then to the map itself, or a list map's first card, once it's drawn
    // (a list map is drawn after its height is known), so the arrow keys work straight away.
    close.current?.focus();
    let timer = 0;
    let tries = 0;
    const moveIn = () => {
      const start = box.current?.querySelector<HTMLElement>("[data-map-stage], [data-mark][tabindex='0'], [data-r][tabindex='0']");
      if (start) {
        if (document.activeElement === close.current) start.focus();
      } else if ((tries += 1) < 10) timer = window.setTimeout(moveIn, 16);
    };
    moveIn();
    const back = opener?.current ?? null;
    return () => {
      window.clearTimeout(timer);
      if (back?.isConnected) back.focus();
    };
  }, [opener]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Nothing in here reaches the page underneath.
    e.stopPropagation();
    if (e.key === "Escape" && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    // What Tab really stops at: not a map's other cards (tabindex -1, the arrow keys reach them), nor anything hidden.
    const all = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
    if (!all.length) return;
    const first = all[0];
    const last = all[all.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || !box.current.contains(at))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (at === last || !box.current.contains(at))) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={onKeyDown}
      data-full-view
      className="fixed inset-x-0 top-0 z-[60] flex flex-col bg-bg text-ink"
      style={{ bottom: "var(--notify-h, 0px)" }}
    >
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-panel py-2 pr-3 pl-4">
        <h2 className="min-w-0 flex-[1_1_16rem] text-[15px] leading-5 font-semibold">{title}</h2>
        {note && <div className="text-[11px] leading-4 text-ink2">{note}</div>}
        <button ref={close} type="button" onClick={onClose} title="Close full screen (Esc)" className="rn-btn rn-btn-sm">
          <X aria-hidden /> Close
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
    </div>,
    document.body,
  );
}

/** Gives its child the height it has to fill, once it's known (a list map needs a number). */
export function FillHeight({ children, less = 0 }: { children: (height: number) => ReactNode; /** Taken off, such as the child's own padding. */ less?: number }) {
  const [height, setHeight] = useState<number | null>(null);
  const watch = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => setHeight((was) => (was === node.clientHeight ? was : node.clientHeight));
    const sizes = new ResizeObserver(measure);
    sizes.observe(node);
    measure();
    return () => sizes.disconnect();
  }, []);
  return (
    <div ref={watch} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {height ? children(Math.max(160, height - less)) : null}
    </div>
  );
}
