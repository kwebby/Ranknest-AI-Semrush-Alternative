import type { SerpRow } from "@/lib/serp/types";
import { ownsHost } from "@/lib/geo/owns";

/**
 * The results page as a column of places, for the SERP Analyzer's Page view.
 *
 * A result's `rank` is its place among everything on the page, so a place that no result holds was
 * taken by something else: a search feature or an ad. The results don't say which, or how tall
 * anything is. So the view counts places, and never draws pixels or guesses what sits in a gap.
 */
export interface Place {
  place: number;
  /** The result in this place, or null when something else took it. */
  row: SerpRow | null;
}

/** A gap this long is drawn as one line, so a far-off result can't stretch the page. */
export const LONG_GAP = 6;

export interface PlaceGap {
  from: number;
  to: number;
}

export type PlaceItem = Place | PlaceGap;

export const isGap = (item: PlaceItem): item is PlaceGap => "from" in item;

/** Every place from the top down to the last result. Rows without a place are left out. */
export function placesOf(rows: readonly SerpRow[]): PlaceItem[] {
  const out: PlaceItem[] = [];
  let next = 1;
  for (const row of [...rows].filter((r) => r.rank >= 1).sort((a, b) => a.rank - b.rank)) {
    const missing = row.rank - next;
    if (missing >= LONG_GAP) out.push({ from: next, to: row.rank - 1 });
    else for (let place = next; place < row.rank; place += 1) out.push({ place, row: null });
    out.push({ place: row.rank, row });
    next = Math.max(next, row.rank + 1);
  }
  return out;
}

/** How many other blocks come before the first result. Null when no result has a place. */
export function blocksAbove(rows: readonly SerpRow[]): number | null {
  const places = rows.map((r) => r.rank).filter((rank) => rank >= 1);
  return places.length ? Math.min(...places) - 1 : null;
}

const plain = (host: string): string => host.trim().toLowerCase().replace(/^www\./, "");

/** Whether a result is on the user's own site, or a subdomain of it. Never its parent domain, unless the site's option says so (lib/geo/owns.ts). */
export function isOwn(domain: string, own: string | null): boolean {
  if (!own || !domain) return false;
  return ownsHost(plain(own), plain(domain));
}
