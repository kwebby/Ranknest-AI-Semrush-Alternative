"use client";

/**
 * Cards of different heights without gaps: a CSS grid with 4 px rows, each card spanning as many as it's tall
 * (measured, and kept right by a ResizeObserver as a card grows, say when a draft opens). The page's order stays
 * the given order, so Tab and screen readers read the cards as listed. The review wall does the same, with its own
 * animations (./Wall.tsx).
 */

import { useEffect, useRef, type ReactNode } from "react";

const ROW = 4;
const GAP = 12;

function fit(wrap: HTMLElement): void {
  const inner = wrap.firstElementChild as HTMLElement | null;
  if (!inner) return;
  const v = `span ${Math.max(1, Math.ceil((inner.offsetHeight + GAP) / ROW))}`;
  if (wrap.style.gridRowEnd !== v) wrap.style.gridRowEnd = v;
}

export function Masonry({ items, min = 300, label }: { items: { key: string; node: ReactNode }[]; min?: number; label?: string }) {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const g = grid.current;
    if (!g) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const wrap = (e.target as HTMLElement).parentElement;
        if (wrap) fit(wrap);
      }
    });
    for (const wrap of g.children) {
      fit(wrap as HTMLElement);
      if (wrap.firstElementChild) ro.observe(wrap.firstElementChild);
    }
    return () => ro.disconnect();
  }, [items]);
  return (
    <div ref={grid} aria-label={label} className="grid auto-rows-[4px] gap-x-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))` }}>
      {items.map((it) => (
        <div key={it.key} className="min-w-0" style={{ gridRowEnd: "span 40" }}>
          {it.node}
        </div>
      ))}
    </div>
  );
}
