import { builtInTemplate } from "./templates";
import type { CarouselTemplate } from "./types";

/**
 * Derives a flat preview style (background / foreground / accent / heading font)
 * from a template's palette, so a carousel can be rendered as readable "draft copy"
 * BEFORE gpt-image-2 has painted any slide.
 *
 * Why the luminance maths: a palette read from a user's own slides is just an unordered hex list.
 * The first color is treated as the canvas, the text color is whichever remaining
 * color contrasts hardest with it (falling back to black/white when nothing in the
 * palette contrasts enough), and the accent is the first leftover.
 *
 * Pure data — safe to import on client or server.
 */

export interface PresetStyle {
  bg: string;
  fg: string;
  accent: string;
  layout: "left" | "center";
  fontPreview: "sans-black" | "condensed" | "serif" | "mono";
}

/** Used when a preset is unknown or its palette has no usable hex values. */
const FALLBACK: PresetStyle = {
  bg: "#f5f3ee",
  fg: "#111111",
  accent: "#ff3b30",
  layout: "left",
  fontPreview: "sans-black",
};

const HEX = /^#([0-9a-f]{6})$/i;

/** Relative luminance (WCAG), used only to rank palette entries by contrast. */
function luminance(hex: string): number {
  const raw = hex.replace("#", "");
  const channel = (at: number) => {
    const v = parseInt(raw.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function deriveStyle(colors: string[] | undefined, styleText = ""): PresetStyle {
  const palette = (colors ?? []).filter((c) => HEX.test(c));
  if (!palette.length) return FALLBACK;

  const bg = palette[0];
  const bgLum = luminance(bg);

  let fg = palette
    .slice(1)
    .sort((a, b) => Math.abs(luminance(b) - bgLum) - Math.abs(luminance(a) - bgLum))[0];
  if (!fg || Math.abs(luminance(fg) - bgLum) < 0.3) fg = bgLum > 0.5 ? "#111111" : "#ffffff";

  const accent = palette.find((c) => c !== bg && c !== fg) ?? palette[palette.length - 1] ?? fg;

  const text = styleText.toLowerCase();
  const fontPreview: PresetStyle["fontPreview"] = /serif/.test(text)
    ? "serif"
    : /mono/.test(text)
      ? "mono"
      : /condensed/.test(text)
        ? "condensed"
        : "sans-black";

  return { bg, fg, accent, layout: "left", fontPreview };
}

/** Preview style for a template that comes with the app. */
export function presetStyle(id: string | null | undefined): PresetStyle {
  const template = builtInTemplate(id);
  return template ? templateStyle(template) : FALLBACK;
}

/** Preview style for any template, the user's own included. */
export const templateStyle = (template: Pick<CarouselTemplate, "colors" | "style">): PresetStyle => deriveStyle(template.colors, template.style);

/**
 * Preview style for a saved carousel. Prefers the palette captured on the doc
 * (user templates carry their colors along) so it still resolves when the preset
 * is not in the built-in library.
 */
export function docStyle(doc: {
  presetId: string;
  source?: { templateColors?: string[] };
}): PresetStyle {
  const carried = doc.source?.templateColors;
  const template = builtInTemplate(doc.presetId);
  return deriveStyle(carried?.length ? carried : template?.colors, template?.style);
}
