"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { pageFor } from "./routes";
import { closeTab, nameTab, neighbourOf, moveTab, NO_TABS, parseTabs, serialiseTabs, visitTab, type TabState } from "./tabs";

/**
 * The open tabs, one set per window, saved in this browser (localStorage). The rules are in tabs.ts.
 * If storage can't be read or written, the tabs still work until the window closes.
 *
 * The address bar decides which tab is current: TabTracker (components/layout/TabStrip.tsx) reports
 * every address, so links, back and forward, and pages that change their own address all count.
 */

const KEY = "ranknest.tabs";
const HOME = "/dashboard";
/** How long a closed tab waits for the next page before it comes back (its page never left). */
const LEAVE_MS = 15_000;

export interface TabsSnapshot extends TabState {
  /** The last path reported, and the tab it belongs to (null: not one of the app's pages). */
  path: string | null;
  current: string | null;
  /** The tab you were on was closed, and its neighbour is opening. */
  leaving: { key: string; to: string } | null;
}

const START: TabsSnapshot = { ...NO_TABS, path: null, current: null, leaving: null };
let snap = START;
let loaded = false;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
/** Names a page gave before its tab opened (a page's effects can run before the shell's). */
const earlyNames = new Map<string, string>();

function update(next: Partial<TabsSnapshot>): void {
  snap = { ...snap, ...next };
  for (const tell of [...listeners]) tell();
}

/** Applies a change to the tabs and saves it. */
function change(next: TabState, also: Partial<TabsSnapshot> = {}): void {
  update({ tabs: next.tabs, closed: next.closed, ...also });
  try {
    window.localStorage.setItem(KEY, serialiseTabs(next));
  } catch {
    /* private window or full storage: the tabs last until the window closes */
  }
}

function load(): TabState {
  loaded = true;
  try {
    return parseTabs(window.localStorage.getItem(KEY));
  } catch {
    return NO_TABS;
  }
}

/** An address is on screen. */
export function visit(path: string, search: string): void {
  clearTimeout(leaveTimer);
  const href = path + search;
  const page = pageFor(href);
  const name = page ? earlyNames.get(page.key) : undefined;
  earlyNames.clear();
  change(visitTab(loaded ? snap : load(), href, Date.now(), name), { path, current: page?.key ?? null, leaving: null });
}

/** Closes a tab. Returns where to go when it's the one on screen. Overview can't be closed while it's the only tab. */
export function close(key: string): string | null {
  const onlyHome = snap.tabs.length === 1 && snap.tabs[0].key === HOME;
  if (onlyHome || !snap.tabs.some((t) => t.key === key)) return null;
  if (key !== snap.current || snap.leaving) {
    change(closeTab(snap, key));
    return null;
  }
  const href = neighbourOf(snap.tabs, key)?.href ?? HOME;
  change(closeTab(snap, key), { leaving: { key, to: pageFor(href)?.key ?? HOME } });
  clearTimeout(leaveTimer);
  // If the next page never opens, this one is still on screen and needs its tab back.
  leaveTimer = setTimeout(() => visit(window.location.pathname, window.location.search), LEAVE_MS);
  return href;
}

/** Moves a tab to a position, counting from 0. */
export function move(key: string, to: number): void {
  const next = moveTab(snap, key, to);
  if (next !== snap) change(next);
}

function setName(href: string, name: string): void {
  const page = pageFor(href);
  if (!page?.inside) return;
  if (!snap.tabs.some((t) => t.key === page.key)) {
    earlyNames.set(page.key, name);
    return;
  }
  const next = nameTab(snap, page.key, name);
  if (next !== snap) change(next);
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const read = () => snap;
const readServer = () => START;

/** The tabs right now, for code that runs on a click. */
export const readTabs = read;

/** The open tabs, kept up to date. */
export function useTabs(): TabsSnapshot {
  return useSyncExternalStore(subscribe, read, readServer);
}

/** The current tab's key. Right from the first render, before the address has been reported. */
export function useCurrentKey(): string | null {
  const pathname = usePathname() ?? "";
  const { path, current } = useTabs();
  return path === pathname ? current : (pageFor(pathname)?.key ?? null);
}

/**
 * Names the current page's tab: usePageTitle(audit?.domain). For pages that open one thing inside a
 * tool (an audit, an AI Flow document, a report …). A tool's own page always keeps the tool's name.
 * Pass null or undefined while the name is loading.
 */
export function usePageTitle(name: string | null | undefined): void {
  const pathname = usePathname() ?? "";
  useEffect(() => {
    if (name) setName(pathname + (window.location.pathname === pathname ? window.location.search : ""), name);
  }, [name, pathname]);
}
