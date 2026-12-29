// What the designs share: the page they're drawn on, the app's own two fonts, and a few small shapes.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WIDTH = 720;
export const HEIGHT = 900;

const fonts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app/fonts");
/** The font goes into the page itself, so drawing a slide never asks for a file or a website. */
const face = (family, file, weights) =>
  `@font-face{font-family:"${family}";font-weight:${weights};src:url(data:font/woff2;base64,${readFileSync(path.join(fonts, file)).toString("base64")}) format("woff2")}`;

let faces = null;

/** One slide as a whole page. `css` is the design's own, `body` is the slide. */
export function page(css, body) {
  faces ??= face("Inter", "inter-latin.woff2", "100 900") + face("JetBrains Mono", "jetbrains-mono-latin.woff2", "100 800");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${faces}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}
body{font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;font-feature-settings:"kern","liga","calt"}
.s{position:relative;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}
.a{position:absolute}
.mono{font-family:"JetBrains Mono",monospace}
.serif{font-family:serif}
.row{display:flex;align-items:center}
.col{display:flex;flex-direction:column}
svg{display:block;overflow:visible}
${css}</style></head><body>${body}</body></html>`;
}

/** Capital letters stretched to exactly this width and height: poster type. Inter's capitals are 0.727 of its size. */
export const fit = (text, width, height, color, weight = 900) =>
  `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><text x="0" y="${height}" font-family="Inter" font-weight="${weight}" font-size="${(height / 0.727).toFixed(1)}" fill="${color}" textLength="${width}" lengthAdjust="spacingAndGlyphs">${text}</text></svg>`;

export const arrow = (color, size = 44, stroke = 4) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${(stroke * 24) / size}" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18M14 5l7 7-7 7"/></svg>`;

export const tick = (color, size = 28, stroke = 3.5) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${(stroke * 24) / size}" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.5 5.5L20 6.5"/></svg>`;

export const cross = (color, size = 28, stroke = 3.5) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${(stroke * 24) / size}" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>`;

/** Points of a star or a sticker's zigzag edge, for <polygon points>. */
export function star(points, outer, inner, cx = 0, cy = 0) {
  return Array.from({ length: points * 2 }, (_, i) => {
    const r = i % 2 ? inner : outer;
    const angle = (Math.PI * i) / points - Math.PI / 2;
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`;
  }).join(" ");
}
