"use client";

import { useSyncExternalStore } from "react";

/** The shell's narrow layout (shell.css), where a page's details panel sits below it instead of beside it. */
const QUERY = "(max-width: 1060px)";

const subscribe = (changed: () => void) => {
  const query = window.matchMedia(QUERY);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

/**
 * Whether the details panel sits below the page. There it takes over a third of a small window, so
 * pages open it only once something is picked.
 */
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
