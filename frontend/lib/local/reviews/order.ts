/**
 * A review pull's order: which businesses, how many of their newest reviews, how fast, and its price from
 * DataForSEO's list price per 10 reviews. Client-safe (the page names the choices, the server prices them).
 */

import { GOOGLE_REVIEWS_PRICE, roundUsd } from "@/lib/dataforseo/prices";
import { FIRST_DEPTHS, MAX_DEPTH, NEW_DEPTHS, type Queue } from "./types";

export interface OrderTarget {
  cid: string;
  name: string;
  own: boolean;
  depth: number;
  mode: "first" | "new";
}

export const QUEUE_LABEL: Record<Queue, string> = { standard: "Standard, within 45 minutes", priority: "Priority, within 5 minutes" };

/** Depth in tens (DataForSEO charges per 10), at least 10, at most 4,490. */
export const tens = (n: number): number => Math.min(MAX_DEPTH, Math.max(10, Math.ceil(n / 10) * 10));

/** "All" of a business's reviews: its review count, capped at DataForSEO's most. Null when the count isn't known. */
export const allDepth = (reviewsCount: number | null | undefined): number | null =>
  typeof reviewsCount === "number" && reviewsCount > 0 ? tens(reviewsCount) : null;

/**
 * The depth a choice asks for, or null when it isn't one of the choices offered: "first" pulls take 50, 100,
 * 200 or "all"; "new" pulls (only the newest, merged into what's there) take 20 or 50.
 */
export function depthOf(mode: "first" | "new", choice: unknown, reviewsCount: number | null | undefined): number | null {
  if (mode === "new") return (NEW_DEPTHS as readonly number[]).includes(choice as number) ? (choice as number) : null;
  if (choice === "all") return allDepth(reviewsCount);
  return (FIRST_DEPTHS as readonly number[]).includes(choice as number) ? (choice as number) : null;
}

/** What one target costs: DataForSEO charges per 10 reviews asked for. */
export const targetPrice = (depth: number, queue: Queue): number => roundUsd(Math.ceil(depth / 10) * GOOGLE_REVIEWS_PRICE[queue]);

const n = (v: number): string => v.toLocaleString("en-US");

/** The price card's lines. */
export function quoteLines(targets: readonly OrderTarget[], queue: Queue): { text: string; price: number }[] {
  const speed = queue === "priority" ? "Priority" : "Standard";
  return targets.map((t) => ({
    text: `${t.own ? "Your reviews" : t.name}: ${t.mode === "new" ? `only the newest ${n(t.depth)}` : `the newest ${n(t.depth)}`}, ${speed}`,
    price: targetPrice(t.depth, queue),
  }));
}

/** The run's short name in lists: "Newest 100 + 2 competitors", "New reviews (20)". */
export function labelOf(targets: readonly OrderTarget[]): string {
  const own = targets.find((t) => t.own);
  const others = targets.filter((t) => !t.own).length;
  const rivals = others ? `${others} competitor${others === 1 ? "" : "s"}` : "";
  if (!own) return `Competitors' reviews (${rivals})`;
  const head = own.mode === "new" ? `New reviews (${n(own.depth)})` : `Newest ${n(own.depth)}`;
  return rivals ? `${head} + ${rivals}` : head;
}
