"use client";

/**
 * The map grid's rank colours, green to red by position, and the crown for #1 ("king"). Colour is never
 * the only signal: every pin carries its number ("20+" when it isn't in the top 20), #1 also gets a
 * crown, and the legend names each step in words.
 *
 * Fixed colours (the design tokens have no green-to-red scale), the same in both themes, because the
 * number sits on the colour: white on the dark steps, black on the light ones, every pair at 4.5:1 or
 * better (5.4, 11.2, 11.6, 8.4, 5.6 and 9.9 to 1). A light ring (lighter in dark mode) keeps the darkest
 * steps visible on a dark map.
 */

import type { SVGProps } from "react";

/** 0 = not in the top 20; 1 = #1–3 … 5 = #16–20. */
export type RankLevel = 0 | 1 | 2 | 3 | 4 | 5;

export const levelOf = (rank: number | null): RankLevel =>
  rank === null ? 0 : rank <= 3 ? 1 : rank <= 7 ? 2 : rank <= 10 ? 3 : rank <= 15 ? 4 : 5;

export const RANK_FILL: Record<RankLevel, string> = {
  1: "#137a3d",
  2: "#7ccf8f",
  3: "#f2b705",
  4: "#f08a24",
  5: "#c62828",
  0: "#5b3a3e",
};

/** The number's colour on each step. */
export const RANK_INK: Record<RankLevel, string> = { 1: "#ffffff", 2: "#000000", 3: "#000000", 4: "#000000", 5: "#ffffff", 0: "#ffffff" };

export const RANK_WORD: Record<RankLevel, string> = { 1: "1–3", 2: "4–7", 3: "8–10", 4: "11–15", 5: "16–20", 0: "20+: not in the top 20" };

/** The ring round every pin: white on a light map, near-white on a dark one. */
export const PIN_RING = "light-dark(#ffffff, #e6e8ea)";

const CROWN_FILL = "#f2b705";
const CROWN_EDGE = "#5c4200";

/** A crown (#1, "king"), drawn in SVG units: `size` wide, its base centred on (x, y). */
export function CrownMark({ x, y, size = 13, ...rest }: { x: number; y: number; size?: number } & Omit<SVGProps<SVGPathElement>, "x" | "y">) {
  const s = size / 24;
  // Lucide's Crown outline, filled.
  return (
    <path
      aria-hidden
      transform={`translate(${x - 12 * s} ${y - 21 * s}) scale(${s})`}
      d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z M5 21h14"
      fill={CROWN_FILL}
      stroke={CROWN_EDGE}
      strokeWidth={1.2 / Math.max(s, 0.01)}
      strokeLinejoin="round"
      {...rest}
    />
  );
}

/** The crown as a small inline icon for text (lists, tables, the legend). */
export function CrownIcon({ className = "", title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={13} height={13} className={`inline-block shrink-0 ${className}`} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path
        d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"
        fill={CROWN_FILL}
        stroke={CROWN_EDGE}
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The legend: each step in words, the crown, and not found. */
export function RankLegend({ className = "", column = false }: { className?: string; column?: boolean }) {
  return (
    <ul className={`flex text-[11px] text-ink2 ${column ? "flex-col items-start gap-1" : "flex-wrap items-center gap-x-3 gap-y-1"} ${className}`} aria-label="What the pin colours mean">
      <li className="inline-flex items-center gap-1.5">
        <CrownIcon />
        #1
      </li>
      {([1, 2, 3, 4, 5, 0] as const).map((l) => (
        <li key={l} className="inline-flex items-center gap-1.5">
          <svg width={12} height={12} aria-hidden>
            <circle cx={6} cy={6} r={5.25} fill={RANK_FILL[l]} style={{ stroke: PIN_RING }} strokeWidth={1.5} />
          </svg>
          {RANK_WORD[l]}
        </li>
      ))}
    </ul>
  );
}
