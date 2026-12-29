"use client";

import { useEffect } from "react";
import { stickyTop, tableScrollMode } from "./stickyTables";

/** The tables and headers in a node that came or went (a header can arrive after its table). */
const TABLE_PARTS = "table,thead";
const holdsTable = (node: Node): boolean => node instanceof Element && (node.matches(TABLE_PARTS) || node.querySelector(TABLE_PARTS) !== null);

/**
 * Keeps every table's header row in view while scrolling, across the app and for tables yet to be
 * written: mounted once in the shell, it clears what would trap a header (see ./stickyTables). Renders
 * nothing. A wrapper with `overflow-auto` or `overflow-y-auto` already scrolls down by itself, so the
 * header sticks inside it and it is left alone. Opt a table out with `<thead data-sticky="off">`.
 */
export function StickyTableHeaders() {
  useEffect(() => {
    const main = document.querySelector("main");
    if (!main) return;

    const seen = new WeakSet<Element>();
    const tables = new Set<HTMLTableElement>();
    // Two kinds, never mixed: a card that clips has no sideways scroll to give, so a mode on it would
    // cap its height with no way to reach the rows below.
    const wrappers = new Set<HTMLElement>();
    const clipped = new Set<HTMLElement>();
    let frame = 0;

    const setMode = (wrapper: HTMLElement) => {
      // Its own width as well as what it holds. Only a `table-fixed` table can overflow its cells while staying
      // the wrapper's width; on any other, scrollWidth counts a tooltip hanging out of a cell. A wide sibling
      // of the table needs the scroll just the same.
      let contentWidth = 0;
      for (const table of wrapper.querySelectorAll("table")) {
        const fixed = getComputedStyle(table).tableLayout === "fixed";
        contentWidth = Math.max(contentWidth, table.offsetWidth, fixed ? table.scrollWidth : 0);
      }
      for (const child of wrapper.children) {
        if (child.nodeName === "TABLE" || child.scrollWidth <= wrapper.clientWidth) continue;
        const { overflowX } = getComputedStyle(child);
        if (overflowX === "visible") contentWidth = Math.max(contentWidth, child.scrollWidth);
      }
      const mode = tableScrollMode({ contentWidth, clientWidth: wrapper.clientWidth });
      if (wrapper.dataset.tableScroll !== mode) wrapper.dataset.tableScroll = mode;
      return mode;
    };

    // After the modes: which scroller a header sticks to depends on them.
    const setTop = (table: HTMLTableElement) => {
      const head = table.tHead;
      if (!head) return;
      for (let el = table.parentElement; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
        // On the table, not its head: React may replace a <thead>, and the new one must stick the same.
        const top = stickyTop(parseFloat(style.paddingTop) || 0);
        if (table.style.getPropertyValue("--thead-top") !== top) table.style.setProperty("--thead-top", top);
        return;
      }
    };

    const resizes = new ResizeObserver(() => {
      for (const wrapper of wrappers) setMode(wrapper);
      for (const table of tables) setTop(table);
    });

    const prepare = (table: HTMLTableElement) => {
      resizes.observe(table);
      tables.add(table);
      for (let el = table.parentElement; el && el !== main; el = el.parentElement) {
        if (el.dataset.tableScroll || el.classList.contains("overflow-x-auto")) {
          resizes.observe(el);
          wrappers.add(el);
          if (setMode(el) === "scrolls") break;
          continue;
        }
        const { overflowX, overflowY } = getComputedStyle(el);
        if (overflowX === "visible" || overflowX === "clip") continue;
        if (overflowX !== "hidden" || overflowY !== "hidden") break;
        // Clipped just the same, but `clip` is not a scroll container, so a header can stick past it.
        el.dataset.tableClip = "";
        clipped.add(el);
      }
      setTop(table);
    };

    const sweep = () => {
      frame = 0;
      for (const table of main.querySelectorAll("table")) {
        if (seen.has(table) || !table.tHead || table.tHead.dataset.sticky === "off") continue;
        seen.add(table);
        prepare(table);
      }
      for (const table of tables) {
        if (table.isConnected) continue;
        tables.delete(table);
        resizes.unobserve(table);
      }
      // A wrapper React kept after its table left must scroll wide content again.
      for (const el of [...wrappers, ...clipped]) {
        if (el.isConnected && el.querySelector("table")) continue;
        delete el.dataset.tableScroll;
        delete el.dataset.tableClip;
        wrappers.delete(el);
        clipped.delete(el);
        resizes.unobserve(el);
      }
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sweep);
    };
    // Only when a table came or went: a chat answer streaming into <main> mutates it constantly.
    const changes = new MutationObserver((records) => {
      for (const { addedNodes, removedNodes } of records) {
        for (const node of addedNodes) {
          if (!holdsTable(node)) continue;
          // A table moved to another wrapper: that wrapper is new to it.
          for (const table of (node as Element).querySelectorAll("table")) seen.delete(table);
          if (node.nodeName === "TABLE") seen.delete(node as Element);
          schedule();
        }
        if ([...removedNodes].some(holdsTable)) schedule();
      }
    });
    changes.observe(main, { childList: true, subtree: true });
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      resizes.disconnect();
    };
  }, []);

  return null;
}
