"use client";

/**
 * Motion helpers for the Local maps. Every one gives the end state at once when the user asked for
 * less motion (or the browser can't animate).
 */

import { useEffect, useRef, useState } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

const ease = (t: number): number => 1 - Math.pow(1 - t, 3);

/** A number that counts from where it was to `value` over `ms`. Null stays null. */
export function useCountUp(value: number | null, reduced: boolean, ms = 700): number | null {
  const [shown, setShown] = useState<number | null>(value);
  const from = useRef<number | null>(value);
  useEffect(() => {
    if (value === null || reduced || from.current === null || typeof requestAnimationFrame === "undefined") {
      from.current = value;
      setShown(value);
      return;
    }
    const start = from.current;
    if (start === value) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const v = start + (value - start) * ease(t);
      from.current = v;
      setShown(v);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced, ms]);
  return shown;
}

/** `value`, changed `delay` ms after it changes (at once when reduced, or when delay is 0). */
export function useDelayed<T>(value: T, delay: number, reduced: boolean): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (reduced || delay <= 0) {
      setShown(value);
      return;
    }
    const t = setTimeout(() => setShown(value), delay);
    return () => clearTimeout(t);
  }, [value, delay, reduced]);
  return reduced || delay <= 0 ? value : shown;
}

/** Runs an element animation unless motion is reduced. Returns nothing; failures are ignored. */
export function animate(el: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions, reduced: boolean): void {
  if (!el || reduced || typeof (el as HTMLElement).animate !== "function") return;
  try {
    (el as HTMLElement).animate(frames, options);
  } catch {
    /* the end state is already drawn */
  }
}

/** 0 → 1 over `ms` while `playing`, then calls `onEnd`. */
export function useTween(playing: boolean, ms: number, onFrame: (t: number) => void, onEnd: () => void): void {
  const latest = useRef({ onFrame, onEnd });
  latest.current = { onFrame, onEnd };
  useEffect(() => {
    if (!playing) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      latest.current.onFrame(t);
      if (t < 1) raf = requestAnimationFrame(step);
      else latest.current.onEnd();
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, ms]);
}
