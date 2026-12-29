"use client";

import { useSyncExternalStore } from "react";

function onThemeChange(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => watch.disconnect();
}

/** Whether the dark theme is on, kept up to date. For React Flow and BlockNote, which must be told. */
export const useDark = (): boolean =>
  useSyncExternalStore(onThemeChange, () => document.documentElement.classList.contains("dark"), () => false);
