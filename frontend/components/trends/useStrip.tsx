"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** One column and its gap (320 px and 12 px). */
const STEP = 332;

export interface Strip {
  /** Goes on the box that scrolls sideways. Its children are the columns. */
  ref: (el: HTMLDivElement | null) => void;
  /** Which columns are in view, counting from 1. */
  first: number;
  last: number;
  total: number;
  move: (by: -1 | 1) => void;
}

/** Follows a row of 320 px columns that scroll sideways together, for the buttons that move it. */
export function useStrip(): Strip {
  const box = useRef<HTMLDivElement | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const [view, setView] = useState({ first: 1, last: 1, total: 0 });

  const ref = useCallback((el: HTMLDivElement | null) => {
    stop.current?.();
    stop.current = null;
    box.current = el;
    if (!el) return;
    const measure = () => {
      const total = el.children.length;
      const first = Math.min(Math.max(1, total), Math.floor((el.scrollLeft + 60) / STEP) + 1);
      const last = Math.max(first, Math.min(total, Math.floor((el.scrollLeft + el.clientWidth + 24) / STEP)));
      setView((v) => (v.first === first && v.last === last && v.total === total ? v : { first, last, total }));
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    const columns = new MutationObserver(measure);
    columns.observe(el, { childList: true });
    el.addEventListener("scroll", measure, { passive: true });
    measure();
    stop.current = () => {
      sizes.disconnect();
      columns.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, []);
  useEffect(() => () => stop.current?.(), []);

  const move = useCallback((by: -1 | 1) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.current?.scrollBy({ left: by * STEP, behavior: still ? "auto" : "smooth" });
  }, []);

  return { ref, ...view, move };
}

/** "Columns 1 to 3 of 5", and buttons to move one column at a time. Nothing when they all fit. */
export function StripButtons({ strip }: { strip: Strip }) {
  const { first, last, total, move } = strip;
  if (total < 2 || last - first + 1 >= total) return null;
  return (
    <div role="group" aria-label="Move between columns" className="flex items-center gap-1.5">
      <span role="status" className="text-[11px] whitespace-nowrap text-ink2">
        Columns {first} to {last} of {total}
      </span>
      <button type="button" aria-label="Show the column to the left" title="Show the column to the left" disabled={first <= 1} onClick={() => move(-1)} className="rn-btn rn-btn-icon rn-btn-sm">
        <ChevronLeft aria-hidden />
      </button>
      <button type="button" aria-label="Show the column to the right" title="Show the column to the right" disabled={last >= total} onClick={() => move(1)} className="rn-btn rn-btn-icon rn-btn-sm">
        <ChevronRight aria-hidden />
      </button>
    </div>
  );
}
