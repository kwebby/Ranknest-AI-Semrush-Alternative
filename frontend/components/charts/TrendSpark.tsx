"use client";

/**
 * A trend line small enough for an insight box: no axes, no tooltip, just the shape of the last
 * few weeks and where it ended up.
 *
 * Inline SVG rather than the chart.js Sparkline in Charts.tsx, for the same reasons as the
 * Viz.tsx kit: it costs nothing at runtime, a grid of twelve boxes is not twelve canvases, and
 * the colour comes from one Tailwind text class, so dark mode re-themes it for free. The line,
 * the area and the end dot all paint with currentColor.
 *
 * The viewBox is stretched to whatever box it sits in (preserveAspectRatio none), so the line
 * keeps a 2px stroke through vector-effect, and the end dot is a zero-length round-capped
 * stroke instead of a circle, which would turn into an ellipse.
 */

const W = 100;
const H = 32;
// Room for the end dot and its halo, so the last point is never cut in half at the edge.
const PAD_X = 3;
const PAD_Y = 4;

const TONES = {
  up: "text-primary",
  down: "text-danger",
  neutral: "text-ink3",
} as const;

export type TrendTone = keyof typeof TONES;

export function TrendSpark({
  points,
  tone = "neutral",
  invert = false,
  label,
  newBadge = false,
  className = "h-8 w-full",
}: {
  points: number[];
  /** Whether the change is good or bad news. It only sets the colour; the shape comes from the data. */
  tone?: TrendTone;
  /** Lower is better (search position): flips the axis so an improvement still climbs. */
  invert?: boolean;
  /** Read out instead of the picture, e.g. "Clicks down 38% over 28 days". */
  label: string;
  /** With fewer than two points there is no line to draw. By default nothing renders; this
   *  shows a small "New" badge instead, for a keyword or page that has no history yet. */
  newBadge?: boolean;
  className?: string;
}) {
  const values = points.filter((v) => Number.isFinite(v));

  if (values.length < 2) {
    if (!newBadge) return null;
    return (
      <span
        title={label}
        className="rn-tag"
      >
        New
      </span>
    );
  }

  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const n = values.length;
  const x = (i: number) => (i / (n - 1)) * (W - PAD_X);
  // A flat series has no range to normalise against; it sits on the middle line rather than
  // dividing by zero or hugging an edge.
  const y = (v: number) => {
    if (span === 0) return H / 2;
    const t = (v - lo) / span;
    return invert ? PAD_Y + t * (H - 2 * PAD_Y) : H - PAD_Y - t * (H - 2 * PAD_Y);
  };

  const line = values.map((v, i) => `${i ? "L" : "M"} ${x(i).toFixed(2)} ${y(v).toFixed(2)}`).join(" ");
  const endX = x(n - 1).toFixed(2);
  const endY = y(values[n - 1]).toFixed(2);
  const dot = `M ${endX} ${endY} h 0`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      overflow="visible"
      className={`${TONES[tone]} ${className}`}
    >
      <path d={`${line} L ${endX} ${H} L 0 ${H} Z`} fill="currentColor" fillOpacity={0.1} />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <path d={dot} stroke="currentColor" strokeOpacity={0.22} strokeWidth={8} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d={dot} stroke="currentColor" strokeWidth={5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
