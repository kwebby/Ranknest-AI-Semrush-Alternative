/**
 * Which tab of the Reviews page is open, and which page of the wall: kept in the page's address, so the browser tab
 * reopens where it was left. Pages are counted from 1 in the address and in words ("Reviews 61–120 of 300").
 * Client-safe, pure.
 */

/** The Reviews page's tabs, in the bar's order. */
export const TABS = ["summary", "months", "topics", "targets", "competitors", "reply", "wall"] as const;
export type Tab = (typeof TABS)[number];
/** Addresses from before the tabs were split: the one "Numbers" tab is Summary now. */
const OLD_TABS: Record<string, Tab> = { numbers: "summary" };

export const PAGE_SIZES = [24, 48, 96] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_SIZE: PageSize = 48;

export interface WallView {
  tab: Tab;
  /** From 1. */
  page: number;
  size: PageSize;
}

export const DEFAULT_VIEW: WallView = { tab: "summary", page: 1, size: DEFAULT_SIZE };

/** How many pages `total` reviews fill, at least 1. */
export const pageCount = (total: number, size: number): number => Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, size)));

/** A page that exists: from 1 to the last. */
export const clampPage = (page: number, total: number, size: number): number => Math.min(Math.max(1, Math.floor(page) || 1), pageCount(total, size));

/** The page a review at `index` (from 0) is on. */
export const pageOf = (index: number, size: number): number => Math.floor(Math.max(0, index) / Math.max(1, size)) + 1;

/** The reviews a page shows, from 1: { from: 61, to: 120 }. Both 0 with no reviews. */
export function rangeOf(page: number, size: number, total: number): { from: number; to: number } {
  if (total <= 0) return { from: 0, to: 0 };
  const p = clampPage(page, total, size);
  return { from: (p - 1) * size + 1, to: Math.min(total, p * size) };
}

/** "Reviews 61–120 of 300", "Review 1 of 1", "No reviews". */
export function rangeWords(page: number, size: number, total: number): string {
  if (total <= 0) return "No reviews";
  const { from, to } = rangeOf(page, size, total);
  const n = (v: number) => v.toLocaleString("en-US");
  if (total === 1) return "Review 1 of 1";
  return from === to ? `Review ${n(from)} of ${n(total)}` : `Reviews ${n(from)}–${n(to)} of ${n(total)}`;
}

/** The slice of a list a page shows. */
export function pageSlice<T>(list: readonly T[], page: number, size: number): T[] {
  const p = clampPage(page, list.length, size);
  return list.slice((p - 1) * size, p * size);
}

/** The view an address asks for; anything it doesn't understand is the usual. */
export function viewFromParams(params: URLSearchParams): WallView {
  const tab = params.get("tab");
  const page = Number(params.get("page"));
  const size = Number(params.get("size")) as PageSize;
  return {
    tab: tab && (TABS as readonly string[]).includes(tab) ? (tab as Tab) : (tab && OLD_TABS[tab]) || DEFAULT_VIEW.tab,
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
    size: PAGE_SIZES.includes(size) ? size : DEFAULT_SIZE,
  };
}

/** The view as address parameters (only what differs from the usual). */
export function viewToParams(view: WallView, params: URLSearchParams): void {
  const set = (k: string, v: string | null) => (v ? params.set(k, v) : params.delete(k));
  set("tab", view.tab === DEFAULT_VIEW.tab ? null : view.tab);
  set("page", view.page > 1 ? String(Math.floor(view.page)) : null);
  set("size", view.size === DEFAULT_SIZE ? null : String(view.size));
}
