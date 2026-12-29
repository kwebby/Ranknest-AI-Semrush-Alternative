"use client";

import { useSyncExternalStore } from "react";

/**
 * True when the user has asked the OS for less motion, and it follows the setting live.
 *
 * Use it for motion that CSS cannot switch off on its own: a JS-driven count, a scroll into
 * view, a canvas loop. Anything already in a stylesheet should use the media query (or
 * Tailwind's motion-reduce:) instead, because that works before React has hydrated.
 *
 * The server and the first hydration pass report false, as there is no window to ask; the
 * real value lands on the next render. Components that mount later (a dialog, a chat reply)
 * read the real value straight away.
 */

const QUERY = "(prefers-reduced-motion: reduce)";

function media(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
}

function subscribe(onChange: () => void): () => void {
  const mq = media();
  if (!mq) return () => {};
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

const read = () => media()?.matches ?? false;
const readOnServer = () => false;

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, read, readOnServer);
}
