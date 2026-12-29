"use client";

/**
 * A chart that fills the space its parent gives it (a flex item that grows) instead of a fixed height,
 * never shorter than `min`. The chart is drawn in a box laid over that space, so its own size can't
 * push the space bigger; the height it's given leaves room for whatever it draws around the plot
 * (its legend, the axis labels), measured after each draw.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function FillChart({ min = 170, className = "", children }: { min?: number; className?: string; children: (height: number) => ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(min);
  useLayoutEffect(() => {
    const o = outer.current, i = inner.current;
    if (!o || !i) return;
    const fit = () => {
      // The plot is the chart's sized box; everything else in the box (legend, labels, padding) stays.
      const plot = i.querySelector<HTMLElement>('[role="img"]');
      const drawn = plot?.offsetHeight ?? 0;
      const extra = i.scrollHeight - drawn;
      const room = o.clientHeight;
      if (!room) return;
      setHeight((was) => {
        const next = Math.max(min, Math.floor(room - extra));
        return Math.abs(next - was) > 1 ? next : was;
      });
    };
    const sizes = new ResizeObserver(fit);
    sizes.observe(o);
    sizes.observe(i);
    fit();
    return () => sizes.disconnect();
  }, [min]);
  return (
    <div ref={outer} className="relative min-h-0 flex-1" style={{ minHeight: min + 48 }}>
      <div ref={inner} className={`absolute inset-x-0 top-0 ${className}`}>
        {children(height)}
      </div>
    </div>
  );
}
