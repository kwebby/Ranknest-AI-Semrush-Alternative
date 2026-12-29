"use client";

/**
 * The scan's scores as tiles that count up to their value, each with its change since the scan it's
 * compared with (an arrow and words, not only colour). Lower ARP and ATRP are better; higher SoLV is.
 */

import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import type { RankMetrics } from "@/lib/local/grid/types";
import { useCountUp } from "../map/motion";

export const fmtRank = (n: number | null): string => (n === null ? "—" : n.toFixed(1));
export const fmtPct = (n: number | null): string => (n === null ? "—" : `${Math.round(n * 100)}%`);
export const shortDate = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

function Change({ now, was, lowerBetter, pct, since }: { now: number | null; was: number | null | undefined; lowerBetter: boolean; pct?: boolean; since: string }) {
  if (now === null || was === null || was === undefined) return null;
  const diff = now - was;
  const size = pct ? Math.round(Math.abs(diff) * 100) : Math.round(Math.abs(diff) * 10) / 10;
  if (!size) {
    return (
      <span className="inline-flex items-center gap-1 text-ink2">
        <Minus className="size-3" aria-hidden /> Same as {since}
      </span>
    );
  }
  const better = lowerBetter ? diff < 0 : diff > 0;
  const Icon = diff < 0 ? ArrowDown : ArrowUp;
  return (
    <span className={`inline-flex items-center gap-1 ${better ? "text-ok" : "text-bad"}`}>
      <Icon className="size-3" aria-hidden />
      {pct ? `${size} pts` : size} {better ? "better" : "worse"} than {since}
    </span>
  );
}

function Tile({ label, hint, value, children, column }: { label: string; hint: string; value: string; children?: React.ReactNode; column?: boolean }) {
  return (
    <div className={`flex min-w-0 flex-col bg-panel ${column ? "px-3 py-1.5" : "gap-1 px-3.5 py-2.5"}`} title={hint}>
      <span className="text-[11px] leading-4 text-ink2">{label}</span>
      <b className={`font-semibold text-ink tabular-nums ${column ? "text-base leading-6" : "text-xl leading-6"}`}>{value}</b>
      <span className="min-h-4 text-[11px] leading-4 text-ink2">{children}</span>
    </div>
  );
}

/**
 * `column`: a strip beside the map (it scrolls if the map is short); otherwise a row of tiles. A column
 * with `className` sized by its parent.
 */
export function GridMetrics({ m, was, since, who, reduced, cost, column = false, className = "" }: { m: RankMetrics; was?: RankMetrics | null; since?: string; who?: string; reduced: boolean; cost?: string | null; column?: boolean; className?: string }) {
  const arp = useCountUp(m.arp, reduced);
  const atrp = useCountUp(m.atrp, reduced);
  const solv = useCountUp(m.solv, reduced);
  const found = useCountUp(m.found, reduced);
  const label = who ? `${who} on this scan` : "This scan";
  return (
    <section
      aria-label={label}
      className={
        column
          ? `flex flex-col divide-y divide-line overflow-y-auto bg-panel text-xs ${className}`
          : `grid grid-cols-[repeat(auto-fit,minmax(min(132px,100%),1fr))] gap-px overflow-hidden rounded-lg border border-line bg-line text-xs ${className}`
      }
    >
      <Tile column={column} label="Top 3 share (SoLV)" hint="Share of points where it's in the top 3" value={fmtPct(solv)}>
        {was && since ? <Change now={m.solv} was={was.solv} lowerBetter={false} pct since={since} /> : `${m.top3} of ${m.points} points`}
      </Tile>
      <Tile column={column} label="Average rank (ARP)" hint="Average rank over the points where it's in the top 20" value={fmtRank(arp)}>
        {was && since ? <Change now={m.arp} was={was.arp} lowerBetter since={since} /> : "Where it's found"}
      </Tile>
      <Tile column={column} label="Average total rank (ATRP)" hint="Average over every point, with 'not in the top 20' counted as 21" value={fmtRank(atrp)}>
        {was && since ? <Change now={m.atrp} was={was.atrp} lowerBetter since={since} /> : "Not found counts as 21"}
      </Tile>
      <Tile column={column} label="Found at" hint="Points where it's in the top 20" value={`${Math.round(found ?? 0)} of ${m.points}`}>
        {was && since ? <Change now={m.points ? m.found / m.points : null} was={was.points ? was.found / was.points : null} lowerBetter={false} pct since={since} /> : "points in the top 20"}
      </Tile>
      {cost !== undefined && (
        <Tile column={column} label="Cost" hint="What DataForSEO reported charging for this scan" value={cost ?? "—"}>
          {cost ? "as reported" : "not reported yet"}
        </Tile>
      )}
    </section>
  );
}
