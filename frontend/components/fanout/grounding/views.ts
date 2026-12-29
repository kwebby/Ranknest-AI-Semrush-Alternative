import type { GroundingRow, GroundingState } from "@/lib/geo/grounding/types";
import type { VisPlatform } from "@/lib/geo/visibility/types";

/** The Grounding page's matrix and board. Pure, so they're tested (__tests__/grounding-views.test.ts). */

export interface MatrixRow {
  key: string;
  keyword: string;
  cells: Partial<Record<VisPlatform, GroundingRow>>;
  /** Every saved answer for this keyword is in `cells`, so an empty cell means none is saved. */
  whole: boolean;
}

/**
 * This page of rows with one line for each keyword, in the table's order.
 *
 * An empty cell only means "none saved" when every saved answer for the keyword is sure to be on this page: no
 * filter left any out (`all`), the order keeps a keyword's rows together (`grouped`), and the page doesn't
 * start or end part-way through it (`more` says if there are pages before and after).
 */
export function matrixOf(rows: readonly GroundingRow[], { all, grouped, more }: { all: boolean; grouped: boolean; more: { before: boolean; after: boolean } }): MatrixRow[] {
  const by = new Map<string, MatrixRow>();
  for (const r of rows) {
    const row = by.get(r.key);
    if (row) row.cells[r.platform] = r;
    else by.set(r.key, { key: r.key, keyword: r.keyword, cells: { [r.platform]: r }, whole: false });
  }
  const out = [...by.values()];
  out.forEach((row, i) => {
    row.whole = all && grouped && !(more.before && i === 0) && !(more.after && i === out.length - 1);
  });
  return out;
}

/** The orders that keep each keyword's rows together. The server's own is by impressions, and it puts equal ones in order of keyword. */
export const keepsTogether = (sort: string | null): boolean => sort === null || sort === "keyword" || sort === "impressions";

/** What can be fixed first: what AI read and didn't cite, then what it never found. */
export const LANES: readonly GroundingState[] = ["retrieved", "not_retrieved", "cited", "unknown"];

/** The board's lanes for the state filter. */
export const lanesFor = (state: string): GroundingState[] => LANES.filter((s) => !state || state === s || (state === "fixable" && (s === "retrieved" || s === "not_retrieved")));
