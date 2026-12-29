"use client";

import type { CSSProperties } from "react";
import type { CarouselRatio, CreditConfig } from "@/lib/carousels/types";
import type { PresetStyle } from "@/lib/carousels/preset-style";
import type { EditorSlide } from "@/lib/carousels/useCarousels";
import { ownPicture } from "./parts";

/**
 * One slide at any size: its painted image, or until there is one, a flat preview of its text in the
 * style's colours, so the script can be checked before anything is spent.
 *
 * The preview's text is sized from the slide's own width (cqw), so the list, the canvas and the large
 * slide all show the same layout. It's only a preview: exports hold painted images and nothing else.
 */

const RATIO_CSS: Record<CarouselRatio, string> = {
  "1:1": "1 / 1",
  "4:5": "4 / 5",
  "9:16": "9 / 16",
};

function frameStyle(ratio: CarouselRatio): CSSProperties {
  return { aspectRatio: RATIO_CSS[ratio] };
}

function headingFont(font: PresetStyle["fontPreview"]): string {
  switch (font) {
    case "sans-black":
      return "font-black tracking-tight";
    case "condensed":
      return "font-extrabold tracking-tight";
    case "serif":
      return "font-serif font-bold";
    case "mono":
      return "font-mono font-bold";
    default:
      return "font-bold";
  }
}

export function SlideFrame({
  slide,
  style,
  ratio,
  credit,
  brandColors,
  className = "",
  cssStyle,
}: {
  slide: EditorSlide;
  style: PresetStyle;
  ratio: CarouselRatio;
  credit?: CreditConfig;
  brandColors?: string[];
  className?: string;
  cssStyle?: CSSProperties;
}) {
  const wrap = `@container relative overflow-hidden ${className}`;
  const src = ownPicture(slide.imageUrl);

  if (src) {
    return (
      <div className={wrap} style={{ ...frameStyle(ratio), ...cssStyle }}>
        <img
          src={src}
          alt={slide.headline}
          draggable={false}
          className="absolute inset-0 h-full w-full select-none object-cover"
          style={{ transform: "translateZ(0)" }}
        />
      </div>
    );
  }

  const fg = style.fg;
  // A forced brand color wins over the template accent for the rule + CTA eyebrow.
  const accent = brandColors?.[0] ?? style.accent;
  const align = style.layout === "left" ? "items-start text-left" : "items-center text-center";
  const size = slide.role === "hook" ? "text-[13cqw] leading-[0.92]" : "text-[8.5cqw] leading-[1.02]";
  const showCredit =
    !!credit && (credit.showOnAll || slide.role === "cta") && !!(credit.handle || credit.website);

  return (
    <div className={wrap} style={{ ...frameStyle(ratio), background: style.bg, color: fg, ...cssStyle }}>
      <div className={`absolute inset-0 flex flex-col justify-center gap-[3.2cqw] p-[8cqw] ${align}`}>
        {slide.role === "body" && (
          <span className="text-[3cqw] font-bold tracking-[0.25em] opacity-45">
            {`0${slide.index + 1}`.slice(-2)}
          </span>
        )}
        {slide.role === "cta" && (
          <span
            className="text-[3cqw] font-bold tracking-[0.25em]"
            style={{ color: accent }}
          >
            The takeaway
          </span>
        )}

        <h3
          className={`${headingFont(style.fontPreview)} ${size} whitespace-pre-line`}
          style={{ color: fg }}
        >
          {slide.headline || "Your headline"}
        </h3>

        {slide.body && (
          <p className="max-w-[88%] whitespace-pre-line text-[4.2cqw] leading-snug opacity-80">
            {slide.body.replace(/\s\/\s/g, "\n")}
          </p>
        )}

        <span
          className="mt-[0.5cqw] h-[1.4cqw] w-[16cqw] rounded-full"
          style={{ background: accent }}
        />
      </div>

      {showCredit && (
        <div className="absolute inset-x-0 bottom-[5.5cqw] flex items-center justify-center gap-[2cqw] text-[3cqw] font-semibold opacity-75">
          {credit.handle && <span>{credit.handle}</span>}
          {credit.handle && credit.website && <span aria-hidden>·</span>}
          {credit.website && <span>{credit.website}</span>}
        </div>
      )}
    </div>
  );
}
