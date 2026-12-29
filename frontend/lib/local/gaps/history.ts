/**
 * Keyword gaps over time: what each finished check found, compared with the check before it. Client-safe
 * and pure. The page steps through the checks (components/local/timeline); these say what changed.
 *
 *  closed  a gap in the check before that isn't one now (you rank for it on page 1, or nobody compared
 *          does any more)
 *  opened  a gap now that wasn't one before
 *  beats   per competitor: the keywords it ranks for where you don't, or where it ranks above you
 */

import type { GapRunData, Opportunity } from "./types";

/** One finished check as the timeline reads it. Rows keep what the page shows; `url` is dropped to stay small. */
export interface GapSnapshot {
  id: string;
  at: string;
  cost: number | null;
  data: GapRunData;
}

/** A check's data without the pages' addresses (the timeline never shows them). */
export function trimmed(data: GapRunData): GapRunData {
  const part = <P extends { rows: { url: string }[] } | null>(p: P): P => (p ? { ...p, rows: p.rows.map((r) => ({ ...r, url: "" })) } : p);
  return { ...data, parts: Object.fromEntries(Object.entries(data.parts).map(([d, p]) => [d, part(p)])), own: part(data.own) };
}

const key = (k: string): string => k.toLowerCase().replace(/\s+/g, " ").trim();

export interface GapChange {
  closed: string[];
  opened: string[];
}

/** Which gaps closed and which opened between two checks' rows (same filters on both). */
export function gapChange(before: readonly Opportunity[], now: readonly Opportunity[]): GapChange {
  const was = new Set(before.map((r) => key(r.keyword)));
  const is = new Set(now.map((r) => key(r.keyword)));
  return {
    closed: before.filter((r) => !is.has(key(r.keyword))).map((r) => r.keyword),
    opened: now.filter((r) => !was.has(key(r.keyword))).map((r) => r.keyword),
  };
}

export interface Beater {
  domain: string;
  name: string | null;
  cid: string | null;
  /** Keywords it ranks for where you don't, or where it ranks above you. */
  beats: number;
}

/** The compared competitors by how many of `rows` they beat you on, most first. */
export function beaters(data: Pick<GapRunData, "competitors">, rows: readonly Opportunity[]): Beater[] {
  return data.competitors
    .map((c) => ({
      domain: c.domain,
      name: c.name,
      cid: c.cid,
      beats: rows.filter((r) => {
        const p = r.positions[c.domain];
        return typeof p === "number" && (r.you === null || p < r.you);
      }).length,
    }))
    .sort((a, b) => b.beats - a.beats || a.domain.localeCompare(b.domain));
}

/** "3 gaps closed, 2 new since Dec 5", or null when nothing changed. */
export function changeWords(c: GapChange, since: string): string | null {
  const parts = [c.closed.length ? `${c.closed.length} gap${c.closed.length === 1 ? "" : "s"} closed` : "", c.opened.length ? `${c.opened.length} new` : ""].filter(Boolean);
  return parts.length ? `${parts.join(", ")} since ${since}` : null;
}
