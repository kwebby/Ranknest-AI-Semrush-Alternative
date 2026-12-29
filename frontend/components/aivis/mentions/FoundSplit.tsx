"use client";

import { StatusMark } from "@/components/v2/StatusMark";

/**
 * What the user's own keyword checks and searches found, split as the table marks each row: cited (a
 * page of the site is a source, whether or not the answer names the brand) and named (in the words, not
 * linked). Both are mentions; cited wins over named. A mark and a word each, never colour alone, the
 * same marks as MentionState.
 */

export interface FoundCounts {
  /** Still found: cited or named. */
  total: number;
  /** Of those, citing you. */
  cited: number;
}

/** The split of `more` the checks found: the fresh ones when a database report or fetched rows are merged, else all. */
export function foundSplit(own: { total: number; totalCited?: number; fresh: number; freshCited?: number; database: boolean } | null | undefined): FoundCounts {
  if (!own) return { total: 0, cited: 0 };
  return own.database ? { total: own.fresh, cited: own.freshCited ?? 0 } : { total: own.total, cited: own.totalCited ?? 0 };
}

const n = (v: number) => v.toLocaleString("en-US");

export function FoundSplit({ total, cited, className = "" }: FoundCounts & { className?: string }) {
  const named = Math.max(0, total - cited);
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-3 gap-y-1 ${className}`}>
      <span title="Your page is a source, whether or not the answer names you">
        <StatusMark tone="ok">{`${n(cited)} cited`}</StatusMark>
      </span>
      <span title="Named in the answer, not linked">
        <StatusMark tone="mid">{`${n(named)} named`}</StatusMark>
      </span>
    </span>
  );
}
