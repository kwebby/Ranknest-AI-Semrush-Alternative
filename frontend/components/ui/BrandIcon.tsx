import { Bot } from "lucide-react";
import { BRAND_ICONS, type BrandIconDef, type BrandKey } from "@/lib/brand-icons";

/**
 * A brand logo in a white rounded chip. The white plate is deliberate — most brand
 * SVGs are full-colour and would disappear on the dark theme without it.
 *
 * The glyph is sized to 62% of the chip so every logo optically matches.
 */

export function BrandIcon({
  name,
  size = 22,
  showLabel = false,
  showTitle = true,
}: {
  name: BrandKey | string;
  size?: number;
  showLabel?: boolean;
  showTitle?: boolean;
}) {
  const meta = BRAND_ICONS[name as BrandKey] as BrandIconDef | undefined;
  const inner = Math.round(0.62 * size);

  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-md bg-white shadow-sm ring-1 ring-black/5"
        style={{ width: size, height: size }}
        title={showTitle ? (meta?.label ?? name) : undefined}
      >
        {meta?.file ? (
          <img
            src={`/brand-icons/${meta.file}`}
            alt={meta.label}
            width={inner}
            height={inner}
            style={{ width: inner, height: inner }}
          />
        ) : (
          <Bot style={{ width: inner, height: inner, color: meta?.color ?? "#0078D4" }} />
        )}
      </span>
      {showLabel && (
        <span className="text-xs font-medium text-brand-fg dark:text-brand-bg">
          {meta?.label ?? name}
        </span>
      )}
    </span>
  );
}
