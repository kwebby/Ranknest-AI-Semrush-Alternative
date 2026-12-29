/**
 * How a keyword's place on the results page has changed. One rule for the page, its exports, its
 * notes and AI chat, so they can't disagree.
 *
 * DataForSEO gives two places for a result: `rank_group` counts only organic results, and
 * `rank_absolute` counts everything on the page, features and ads included. The position shown is
 * `rank_group`, but the only earlier place it gives is a `rank_absolute`. The two used to be compared,
 * so a result that fell from 6th to 7th on the page could read "5 (down from 6)", and one whose
 * earlier place on the page happened to equal its position read "down", with no number. Now only the
 * two `rank_absolute`s are compared. The old one is never shown beside the position, which is of the
 * other kind: only how many places the result moved.
 *
 * Pure: safe on client and server.
 */

import type { DomainKeywordRow, PositionChange } from "./types";

/** A real place on a page: a whole number, from 1. */
const isPlace = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;

/**
 * Places moved on the whole page since the last check: above 0 is up, below 0 is down, and 0 is
 * unchanged. Null when either number is missing, so there's nothing to compare.
 */
export function placesMoved(now: unknown, before: unknown): number | null {
  return isPlace(now) && isPlace(before) ? before - now : null;
}

/** A row's change, from its numbers. A new result has no earlier place, so it's only "new". */
export function changeFrom(isNew: boolean, moved: number | null): { posChange: PositionChange; moved: number | null } {
  if (isNew) return { posChange: "new", moved: null };
  return { posChange: moved ? (moved > 0 ? "up" : "down") : null, moved };
}

/**
 * "new", "up 2", "down 1", or "" for no change. Rows loaded before this was fixed have no `moved`, and
 * their only earlier number is of the wrong kind, so only "new" is kept for them.
 */
export function changeText(row: Pick<DomainKeywordRow, "posChange" | "moved">): string {
  if (row.posChange === "new") return "new";
  return row.moved ? `${row.moved > 0 ? "up" : "down"} ${Math.abs(row.moved)}` : "";
}

/** What the number in changeText counts, in words. */
export const CHANGE_MEANS = "Up and down count places on the whole results page, including features and ads. The position counts only organic results.";
