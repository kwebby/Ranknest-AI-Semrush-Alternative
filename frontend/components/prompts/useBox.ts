"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** How wide some text is, in px, in the page's own font. */
export type Measure = (text: string, size: 11 | 12 | 13, weight: 400 | 500 | 600) => number;

/**
 * An element's size, kept up to date, and how wide text is in its font: for charts that place their own
 * labels. The size is 0 until it's on the page, so nothing is measured on the server.
 */
export function useBox(): { ref: (el: HTMLElement | null) => (() => void) | undefined; size: { w: number; h: number }; measure: Measure } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [font, setFont] = useState("sans-serif");
  // Changes once the font has loaded, because it changes how wide the words are.
  const [loaded, setLoaded] = useState(0);

  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined;
    setFont(getComputedStyle(el).fontFamily || "sans-serif");
    const read = () => setSize((was) => (was.w === el.clientWidth && was.h === el.clientHeight ? was : { w: el.clientWidth, h: el.clientHeight }));
    const watch = new ResizeObserver(read);
    watch.observe(el);
    read();
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, []);

  const measure = useMemo<Measure>(() => {
    const widths = new Map<string, number>();
    let pen: CanvasRenderingContext2D | null | undefined;
    return (text, px, weight) => {
      const key = `${loaded} ${px} ${weight} ${text}`;
      const known = widths.get(key);
      if (known !== undefined) return known;
      if (pen === undefined) pen = document.createElement("canvas").getContext?.("2d") ?? null;
      if (pen) pen.font = `${weight} ${px}px ${font}`;
      // The page gives every digit the same width, a zero's, but a canvas doesn't. Without a canvas, guess a little wide.
      const width = pen ? pen.measureText(text.replace(/\d/g, "0")).width : text.length * px * 0.6;
      widths.set(key, width);
      return width;
    };
  }, [font, loaded]);

  return { ref, size, measure };
}
