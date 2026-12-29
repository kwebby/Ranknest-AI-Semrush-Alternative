"use client";

import { useEffect, useState } from "react";

/** What the two buttons cover when neither has anything to say, with a gap beside them. */
const USUAL = 92;
/** The buttons' own gap from the edge of the window, and some air. */
const GAP = 18;

/**
 * How much of the bottom-right corner the quick note and AI chat buttons cover.
 *
 * The chat button grows to fit a word while there's news ("Needs your answer", "Working…",
 * "New reply"), so a fixed number would let it cover the end of the animation bar. The buttons
 * belong to the app, not to this page, and come and go as its toolbar does.
 */
export function useCorner(): number {
  const [room, setRoom] = useState(USUAL);
  useEffect(() => {
    let buttons: Element | null = null;
    let dock: Element | null = null;
    const sizes = new ResizeObserver(() => {
      if (buttons) setRoom(Math.max(USUAL, Math.ceil(buttons.getBoundingClientRect().width) + GAP));
    });
    const find = () => {
      const next = dock?.querySelector(".wb-corner") ?? null;
      if (next === buttons) return;
      sizes.disconnect();
      buttons = next;
      if (next) sizes.observe(next, { box: "border-box" });
      else setRoom(USUAL);
    };
    const changes = new MutationObserver(() => {
      if (!dock?.isConnected) {
        dock = document.querySelector("[data-dock]");
        if (!dock) return;
        // Found it: from now on only its own children matter.
        changes.disconnect();
        changes.observe(dock, { childList: true });
      }
      find();
    });
    dock = document.querySelector("[data-dock]");
    if (dock) changes.observe(dock, { childList: true });
    else changes.observe(document.body, { childList: true, subtree: true });
    find();
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, []);
  return room;
}
