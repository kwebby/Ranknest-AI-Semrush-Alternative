import { activeFor, cleanHref, pageFor } from "./routes";

/**
 * The tab strip's rules: opening, closing, moving and naming tabs, and reading them back from
 * storage. Pure: the store (tabStore.ts) keeps the state and saves it.
 *
 * Saved tabs are never trusted. Only an address, a name and a time are read back; the address must be
 * one of this app's own pages (routes.ts), and everything else is worked out again from it.
 */

export const MAX_TABS = 20;
export const MAX_CLOSED = 10;
export const MAX_TITLE = 120;
/** Longer than anything the app saves. */
const MAX_SAVED = 100_000;

export interface Tab {
  key: string;
  href: string;
  /** The page's own name (usePageTitle). Without one, the tab uses its page's label. */
  title?: string;
  /** When it was last on screen. When there are too many tabs, the one unused for longest goes. */
  at: number;
}

export interface TabState {
  tabs: readonly Tab[];
  /** Recently closed, newest first. */
  closed: readonly Tab[];
}

export const NO_TABS: TabState = { tabs: [], closed: [] };

/** One short line of plain text, without characters that hide or reorder text. */
export function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .slice(0, MAX_TITLE * 4)
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ")
    .trim();
  if (!text) return undefined;
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;
}

/** A tab for an address, or null when it isn't one of the app's pages. Only pages inside a tool take a name. */
export function makeTab(href: unknown, title?: unknown, time?: unknown): Tab | null {
  const clean = cleanHref(href);
  const page = clean ? pageFor(clean) : null;
  if (!clean || !page) return null;
  const name = page.inside ? cleanTitle(title) : undefined;
  return { key: page.key, href: clean, ...(name ? { title: name } : {}), at: typeof time === "number" && Number.isFinite(time) ? time : 0 };
}

/** What the strip and the palette show for a tab. */
export function tabLabel(tab: Tab): string {
  return tab.title ?? pageFor(tab.href)?.label ?? "";
}

function readList(value: unknown, max: number): Tab[] {
  if (!Array.isArray(value)) return [];
  const out: Tab[] = [];
  for (const entry of value.slice(0, 200)) {
    if (!entry || typeof entry !== "object") continue;
    const { href, title, at } = entry as Record<string, unknown>;
    const tab = makeTab(href, title, at);
    if (tab && !out.some((t) => t.key === tab.key)) out.push(tab);
    if (out.length === max) break;
  }
  return out;
}

/** Saved tabs, checked. Anything that can't be read is left out. Never throws. */
export function parseTabs(raw: string | null): TabState {
  if (!raw || raw.length > MAX_SAVED) return NO_TABS;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object") return NO_TABS;
    const { tabs: open, closed } = saved as Record<string, unknown>;
    const tabs = readList(open, MAX_TABS);
    return { tabs, closed: readList(closed, MAX_CLOSED).filter((t) => !tabs.some((o) => o.key === t.key)) };
  } catch {
    return NO_TABS;
  }
}

export function serialiseTabs(state: TabState): string {
  const plain = ({ href, title, at }: Tab) => ({ href, title, at });
  return JSON.stringify({ tabs: state.tabs.map(plain), closed: state.closed.map(plain) });
}

const addClosed = (closed: readonly Tab[], tab: Tab): Tab[] => [tab, ...closed.filter((t) => t.key !== tab.key)].slice(0, MAX_CLOSED);

/** A page came on screen: its tab now points at it, or a new tab opens at the end. */
export function visitTab(state: TabState, href: string, now: number, title?: string): TabState {
  const made = makeTab(href, title, now);
  if (!made) return state;
  const open = state.tabs.find((t) => t.key === made.key);
  if (open) {
    const next: Tab = { ...made, title: made.title ?? open.title };
    return { ...state, tabs: state.tabs.map((t) => (t === open ? next : t)) };
  }
  const before = state.closed.find((t) => t.key === made.key);
  let tabs: Tab[] = [...state.tabs, { ...made, title: made.title ?? before?.title }];
  let closed = state.closed.filter((t) => t.key !== made.key);
  while (tabs.length > MAX_TABS) {
    const oldest = tabs.filter((t) => t.key !== made.key).reduce((a, b) => (b.at < a.at ? b : a));
    tabs = tabs.filter((t) => t !== oldest);
    closed = addClosed(closed, oldest);
  }
  return { tabs, closed };
}

/** The tab next to this one: the one on its right, or else on its left. */
export function neighbourOf(tabs: readonly Tab[], key: string): Tab | null {
  const i = tabs.findIndex((t) => t.key === key);
  return i < 0 ? null : (tabs[i + 1] ?? tabs[i - 1] ?? null);
}

export function closeTab(state: TabState, key: string): TabState {
  const tab = state.tabs.find((t) => t.key === key);
  if (!tab) return state;
  return { tabs: state.tabs.filter((t) => t !== tab), closed: addClosed(state.closed, tab) };
}

/** Moves a tab to a position, counting from 0. */
export function moveTab(state: TabState, key: string, to: number): TabState {
  const from = state.tabs.findIndex((t) => t.key === key);
  const target = Math.max(0, Math.min(state.tabs.length - 1, Math.trunc(to)));
  if (from < 0 || from === target) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(target, 0, tab);
  return { ...state, tabs };
}

/** Names a tab. Only pages inside a tool have names of their own. */
export function nameTab(state: TabState, key: string, title: string): TabState {
  const name = cleanTitle(title);
  const tab = state.tabs.find((t) => t.key === key);
  if (!tab || !name || tab.title === name || !pageFor(tab.href)?.inside) return state;
  return { ...state, tabs: state.tabs.map((t) => (t === tab ? { ...t, title: name } : t)) };
}

/**
 * Where a link to a tool goes (the sidebar and ⌘K): back to the page you left in its tab, or to the
 * tool's first page when you're already in that tab, so there's always a way back to it.
 */
export function resumeHref(tabs: readonly Tab[], toolHref: string, currentKey: string | null): string {
  const tab = tabs.find((t) => t.key !== currentKey && !pageFor(t.href)?.inside && activeFor(t.href.split("?")[0])?.child.href === toolHref);
  return tab?.href ?? toolHref;
}
