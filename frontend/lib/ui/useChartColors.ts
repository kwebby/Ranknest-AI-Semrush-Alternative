"use client";

import { useSyncExternalStore } from "react";

/**
 * The design's colours as real values ("#2a78d6"), for chart.js: a canvas can't read CSS variables.
 * Follows the theme switch. SVG and HTML charts don't need this; they use var(--s1) directly.
 */
const LIGHT = {
  panel: "#ffffff", line: "#dadde2", line2: "#c3c8cf", ink: "#17191c", ink2: "#474d55", ink3: "#5c636d",
  acc: "#0f7a43", ok: "#2456e6", mid: "#b07800", bad: "#b3166b",
  s1: "#2a78d6", s2: "#eb6834", s3: "#1baf7a", s4: "#eda100", s5: "#e87ba4", ref: "#6f7782",
};
export type ChartColors = typeof LIGHT;

let shown: ChartColors = LIGHT;
let readFor: string | null = null;

function current(): ChartColors {
  const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
  if (readFor !== theme) {
    const style = getComputedStyle(document.documentElement);
    const next = { ...LIGHT };
    for (const name of Object.keys(LIGHT) as (keyof ChartColors)[]) next[name] = style.getPropertyValue(`--${name}`).trim() || LIGHT[name];
    shown = next;
    readFor = theme;
  }
  return shown;
}

function onThemeChange(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => watch.disconnect();
}

export const useChartColors = (): ChartColors => useSyncExternalStore(onThemeChange, current, () => LIGHT);

/** "var(--s1)" as its value; any other colour as it is. */
export function chartColor(color: string, colors: ChartColors): string {
  const name = /^var\(--(\w+)\)$/.exec(color.trim())?.[1];
  return name && name in colors ? colors[name as keyof ChartColors] : color;
}

/** A #rrggbb colour made see-through. Anything else is returned as it is. */
export const faded = (color: string, opacity: number): string =>
  /^#[0-9a-f]{6}$/i.test(color) ? color + Math.round(opacity * 255).toString(16).padStart(2, "0") : color;
