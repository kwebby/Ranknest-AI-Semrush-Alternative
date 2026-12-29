import { BRAND_BLOCKS, BRAND_TILE } from "./brandShapes";

/**
 * The RanknestAI icon: four blocks that make an R, on Forest. The same drawing as the app icon
 * (both use brandShapes.ts). It never moves; the assistant's
 * animated version is Mascot.
 */
export function BrandMark({
  size = 48,
  decorative = false,
  className = "",
}: {
  /** Rendered width and height in px. At 24 and under, the gaps between the blocks are wider. */
  size?: number;
  /** Next to text that already says RanknestAI: hidden from screen readers. */
  decorative?: boolean;
  className?: string;
}) {
  const a11y = decorative
    ? { "aria-hidden": true as const, focusable: "false" as const }
    : { role: "img", "aria-label": "RanknestAI" };

  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={`shrink-0 ${className}`} {...a11y}>
      <rect width={64} height={64} rx={15} fill={BRAND_TILE} />
      {/* Forest is close to the dark theme's background, so the icon gets a thin edge there. */}
      <rect x={0.5} y={0.5} width={63} height={63} rx={14.5} fill="none" stroke="#fff" strokeOpacity={0.14} className="hidden dark:block" />
      {BRAND_BLOCKS[size <= 24 ? "small" : "large"].map((b) => (
        <path key={b.part} d={b.d} fill={b.fill} />
      ))}
    </svg>
  );
}
