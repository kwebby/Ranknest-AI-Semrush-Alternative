"use client";

import { useEffect, useState } from "react";

/** Whether a media query matches now (false on the server and in the first render). */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const set = () => setOn(mq.matches);
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, [query]);
  return on;
}

/** The width at which the Frame puts its side panel under the page. */
export const NARROW = "(max-width: 1060px)";
/** A short window, where every line above the map costs map. */
export const SHORT = "(max-height: 760px)";
