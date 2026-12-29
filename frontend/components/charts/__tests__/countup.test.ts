// CountUp (components/charts/Charts.tsx), which /reports' Traffic Overview tiles use through
// TrafficSources: with reduced motion asked for it prints the final number on its first render and
// never asks for an animation frame; without, it still counts up from zero, and a later change
// counts from where it stood. Run through the dashboard's hookRunner, so its effects and
// useReducedMotion (useSyncExternalStore over a stubbed matchMedia) run as in a browser.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { CountUp } from "../Charts";

type Frame = (now: number) => void;
const g = globalThis as unknown as {
  window?: unknown;
  requestAnimationFrame?: (cb: Frame) => number;
  cancelAnimationFrame?: (id: number) => void;
};
const saved = { window: g.window, raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };

afterEach(() => {
  g.window = saved.window;
  g.requestAnimationFrame = saved.raf;
  g.cancelAnimationFrame = saved.caf;
});

/**
 * The OS motion setting as matchMedia reports it, and the frames CountUp asks for. `os.reduce` can
 * be flipped mid-test; hookRunner's useSyncExternalStore reads it on the next render, which a
 * rerender stands in for (React re-renders on the store's change event).
 */
function browser(reduce: boolean) {
  const frames: Frame[] = [];
  const os = { reduce };
  g.window = {
    matchMedia: (query: string) => ({
      matches: os.reduce && query === "(prefers-reduced-motion: reduce)",
      addEventListener() {},
      removeEventListener() {},
    }),
  };
  g.requestAnimationFrame = (cb) => frames.push(cb);
  g.cancelAnimationFrame = () => {};
  return Object.assign(frames, { os });
}

const text = (el: unknown) => renderToStaticMarkup(el as ReturnType<typeof CountUp>);

describe("CountUp", () => {
  it("prints the final number at once under reduced motion, with no animation frame", async () => {
    const frames = browser(true);
    const h = mount(CountUp, { value: 1943.4 });
    assert.equal(text(h.result), "<span class=\"\">1,943</span>");
    h.rerender({ value: 2500 });
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">2,500</span>", "a new value lands at once too");
    assert.equal(frames.length, 0, "no requestAnimationFrame");
    h.unmount();
  });

  it("keeps the caller's format under reduced motion", () => {
    browser(true);
    const h = mount(CountUp, { value: 0.4567, format: (n: number) => `${(n * 100).toFixed(1)}%`, className: "tabular-nums" });
    assert.equal(text(h.result), "<span class=\"tabular-nums\">45.7%</span>");
    h.unmount();
  });

  it("keeps showing the final number when the setting is turned off mid-session", async () => {
    // In Chromium the Clicks tile went "1,364" → "0" → "1,364": display had stayed at its initial 0
    // under reduced motion, and the render after the setting went off printed it before any frame.
    const frames = browser(true);
    const h = mount(CountUp, { value: 1364 });
    await h.settle();
    h.rerender({ value: 1500 });
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">1,500</span>");
    frames.os.reduce = false;
    h.rerender({ value: 1500 });
    assert.equal(text(h.result), "<span class=\"\">1,500</span>", "no frame of an older number");
    while (frames.length) frames.shift()!(performance.now() + 10_000);
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">1,500</span>", "and nothing to count once frames run");
    h.rerender({ value: 1600 });
    frames.shift()!(performance.now() - 40);
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">1,500</span>", "a later change counts from where it stood, not from zero");
    h.unmount();
  });

  it("still counts up from zero without it", async () => {
    const frames = browser(false);
    const h = mount(CountUp, { value: 1943, duration: 900 });
    assert.equal(text(h.result), "<span class=\"\">0</span>");
    assert.equal(frames.length, 1, "asked for a frame");
    const t0 = performance.now();
    frames.shift()!(t0 + 450);
    await h.settle();
    const mid = Number(text(h.result).replace(/\D/g, ""));
    assert.ok(mid > 0 && mid < 1943, `half way: ${mid}`);
    frames.shift()!(t0 + 10_000);
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">1,943</span>");
    h.unmount();
  });

  it("never shows a number below where it started when a frame is stamped before the count began", async () => {
    // A frame's timestamp is when the frame began; in Chromium /reports' tiles read "-57" on the first one.
    const frames = browser(false);
    const h = mount(CountUp, { value: 1364, duration: 900 });
    frames.shift()!(performance.now() - 40);
    await h.settle();
    assert.equal(text(h.result), "<span class=\"\">0</span>");
    h.unmount();
  });
});
