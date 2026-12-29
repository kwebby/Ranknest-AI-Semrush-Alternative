/**
 * Colour arithmetic for report palettes: a user's brand colours are whatever their logo uses,
 * so the template cannot assume one reads on white or carries white text. Everything here works
 * on "#rrggbb" (lib/reports/brand/types normalizeHex) and returns "#rrggbb".
 *
 * Pure: safe on client and server.
 */

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const s = hex.replace(/^#/, "");
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function hex([r, g, b]: Rgb): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `amount` of `b` mixed into `a` (0 = a, 1 = b). */
export function mix(a: string, b: string, amount: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return hex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * amount) as Rgb);
}

const INK = "#111827";
const WHITE = "#ffffff";

/** White or near-black, whichever reads better on `background`. */
export function inkOn(background: string): string {
  return contrast(background, WHITE) >= contrast(background, INK) ? WHITE : INK;
}

/**
 * The colour itself when it reads as text on white at `min` contrast, else the same hue darkened
 * until it does. A lemon-yellow brand still gets yellow blocks, but its headings come out ochre.
 */
export function readableOnWhite(color: string, min = 4.5): string {
  if (contrast(color, WHITE) >= min) return color;
  for (let t = 0.1; t <= 1.0001; t += 0.05) {
    const darker = mix(color, "#000000", t);
    if (contrast(darker, WHITE) >= min) return darker;
  }
  return INK;
}

/** A pale wash of the colour for panels behind dark text. */
export function tint(color: string, amount = 0.9): string {
  return mix(color, WHITE, amount);
}
