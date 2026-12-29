"use client";

import { useEffect, useRef, useState } from "react";
import { BRAND_BLOCKS, BRAND_TILE } from "./brandShapes";

/**
 * The RanknestAI assistant: the brand mark, whose four blocks show what it is doing. The shapes
 * come from brandShapes.ts, so it is always the same drawing as the app icon.
 *
 * Each block is its own path, so globals.css can move it per `state`:
 *   idle      still
 *   listening the blocks move slightly apart
 *   thinking  the blocks light up one after another, clockwise
 *   done      the blocks pop back into place, once
 *   error     the gold leg slips out of place and everything dims; nothing loops
 *
 * Only transform and opacity animate, and only when the OS allows motion. With reduced motion
 * each state is a still pose ("done" looks the same as "idle"). Motion also stops while the mark
 * is scrolled out of view, and `animated={false}` keeps it still for places that show many at
 * once (an avatar on every chat reply).
 *
 * The state is never conveyed by the picture alone: callers pair "thinking" with visible text.
 */

export type MascotState = "idle" | "listening" | "thinking" | "done" | "error";

export function Mascot({
  size = 48,
  state = "idle",
  decorative = false,
  animated = true,
  className = "",
}: {
  /** Rendered width and height in px, from 28 (chat) up to the 88 hero and beyond. */
  size?: number;
  state?: MascotState;
  /** Next to text that already names the assistant: hidden from screen readers. */
  decorative?: boolean;
  /** False holds a still pose for the state, e.g. for avatars repeated down a thread. */
  animated?: boolean;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [offscreen, setOffscreen] = useState(false);

  // Loops cost little but not nothing, and a mark scrolled out of the thread has
  // nobody to show anything to. Hidden tabs are already throttled by the browser.
  useEffect(() => {
    const el = ref.current;
    if (!el || !animated || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [animated]);

  const a11y = decorative
    ? { "aria-hidden": true as const, focusable: "false" as const }
    : { role: "img", "aria-label": "RanknestAI assistant" };

  return (
    <svg
      ref={ref}
      viewBox="0 0 64 64"
      width={size}
      height={size}
      data-state={state}
      data-motion={animated && !offscreen ? "on" : "off"}
      className={className ? `rn-mascot shrink-0 ${className}` : "rn-mascot shrink-0"}
      {...a11y}
    >
      <rect width={64} height={64} rx={15} fill={BRAND_TILE} />
      {/* Forest is close to the dark theme's background, so the icon gets a thin edge there. */}
      <rect x={0.5} y={0.5} width={63} height={63} rx={14.5} fill="none" stroke="#fff" strokeOpacity={0.14} className="hidden dark:block" />
      {BRAND_BLOCKS[size <= 24 ? "small" : "large"].map((b) => (
        <path key={b.part} data-part={b.part} d={b.d} fill={b.fill} />
      ))}
    </svg>
  );
}
