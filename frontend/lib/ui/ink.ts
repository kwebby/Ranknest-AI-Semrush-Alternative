/**
 * A status colour used as TEXT, readable in both themes.
 *
 * Reports colour a score or a severity with one hex — the bar, the tint behind a pill and
 * the number itself. Those hexes were picked against a white card; on the dark green card
 * red-500 is 3.4:1 and blue-500 3.5:1. `ink(hex)` returns `var(--ink-<hex>, <hex>)`. Light
 * mode defines no such variable, so the colour is exactly what it was; globals.css gives
 * each status hex a lighter step of the same hue under `.dark`.
 *
 * For `color` only. Bars, dots and `${hex}1a` tints keep the raw hex.
 *
 * Client-safe.
 */
export const ink = (hex: string): string => {
  const h = hex.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(h) ? `var(--ink-${h.slice(1)}, ${h})` : hex;
};
