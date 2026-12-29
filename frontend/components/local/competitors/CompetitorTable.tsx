"use client";

/** Every competitor as a row, best average total rank first, synced with the map: hover a row to find its pin, choose it to open its card. */

import { useMemo } from "react";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { fmtPct, fmtRank } from "../grid/GridMetrics";
import { CrownIcon } from "../grid/rankScale";
import type { Competitor } from "./useCompetitors";

export function CompetitorTable({
  list,
  you,
  selected,
  hovered,
  onSelect,
  onHover,
  scrollClass,
}: {
  list: Competitor[];
  you: Competitor | null;
  selected: string | null;
  hovered: string | null;
  onSelect: (cid: string) => void;
  onHover: (cid: string | null) => void;
  /** A height limit: the table scrolls in its own box with the header kept in view. */
  scrollClass?: string;
}) {
  const columns = useMemo(
    () => ({
      name: (c: Competitor) => c.place.name,
      category: (c: Competitor) => c.place.category ?? "",
      rating: { value: (c: Competitor) => c.place.rating ?? -1, first: "desc" as const },
      reviews: { value: (c: Competitor) => c.place.reviews ?? -1, first: "desc" as const },
      km: (c: Competitor) => c.km ?? 999,
      arp: (c: Competitor) => c.stat?.arp ?? 99,
      atrp: (c: Competitor) => c.stat?.atrp ?? 99,
      solv: { value: (c: Competitor) => c.stat?.solv ?? -1, first: "desc" as const },
      top3: { value: (c: Competitor) => c.stat?.top3 ?? -1, first: "desc" as const },
      top1: { value: (c: Competitor) => c.stat?.top1 ?? -1, first: "desc" as const },
    }),
    [],
  );
  const sort = useTableSort(list, columns);
  const row = (c: Competitor, isYou: boolean) => (
    <tr
      key={c.place.cid}
      onMouseEnter={() => !isYou && onHover(c.place.cid)}
      onMouseLeave={() => !isYou && onHover(null)}
      className={isYou ? "bg-tint" : selected === c.place.cid ? "bg-raise font-medium" : hovered === c.place.cid ? "bg-raise" : ""}
    >
      <td className="max-w-[280px]">
        <span className="flex min-w-0 items-center gap-1.5">
          {c.place.domain ? <SiteIcon site={c.place.domain} untrusted size={14} /> : <span className="inline-block size-3.5 shrink-0" aria-hidden />}
          {isYou ? (
            <span className="truncate font-semibold">{c.place.name}</span>
          ) : (
            <button
              type="button"
              className="truncate rounded-sm text-left text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
              onClick={() => onSelect(c.place.cid)}
              onFocus={() => onHover(c.place.cid)}
              onBlur={() => onHover(null)}
              aria-pressed={selected === c.place.cid}
            >
              {c.place.name}
            </button>
          )}
          {isYou && <span className="rn-tag shrink-0">You</span>}
          {c.watched && <span className="rn-tag shrink-0">Following</span>}
          {!c.scanned && c.nearby && <span className="rn-tag shrink-0" title="Found by a nearby search, not seen in your scans">Nearby</span>}
        </span>
      </td>
      <td className="max-w-[160px] truncate text-ink2">{c.place.category ?? "—"}</td>
      <td className="text-right tabular-nums">{c.place.rating === null ? "—" : c.place.rating.toFixed(1)}</td>
      <td className="text-right tabular-nums">{c.place.reviews === null ? "—" : c.place.reviews.toLocaleString("en-US")}</td>
      <td className="text-right tabular-nums">{isYou ? "—" : c.km === null ? "—" : c.km < 1 ? `${Math.round(c.km * 1000)} m` : `${c.km.toFixed(1)} km`}</td>
      <td className="text-right tabular-nums">{fmtRank(c.stat?.arp ?? null)}</td>
      <td className="text-right font-medium tabular-nums">{fmtRank(c.stat?.atrp ?? null)}</td>
      <td className="text-right tabular-nums">{fmtPct(c.stat?.solv ?? null)}</td>
      <td className="text-right tabular-nums">{c.stat ? `${c.stat.top3} of ${c.stat.points}` : "—"}</td>
      <td className="text-right tabular-nums">
        {c.stat ? (
          <span className="inline-flex items-center justify-end gap-1" aria-label={`#1 at ${c.stat.top1} point${c.stat.top1 === 1 ? "" : "s"}`}>
            {c.stat.top1 > 0 && <CrownIcon />}
            {c.stat.top1}
          </span>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
  return (
    <div className={scrollClass ? `${scrollClass} overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel` : "overflow-x-auto"}>
      <table className="rn-tbl w-full">
        <caption className="sr-only">Competitors, best average total rank first</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="name">Business</SortableTh>
            <SortableTh sort={sort} col="category">Category</SortableTh>
            <SortableTh sort={sort} col="rating" align="right">Rating</SortableTh>
            <SortableTh sort={sort} col="reviews" align="right">Reviews</SortableTh>
            <SortableTh sort={sort} col="km" align="right">Distance</SortableTh>
            <SortableTh sort={sort} col="arp" align="right" title="Average rank where it's found">ARP</SortableTh>
            <SortableTh sort={sort} col="atrp" align="right" title="Average rank over every point; not found counts as 21">ATRP</SortableTh>
            <SortableTh sort={sort} col="solv" align="right" title="Share of points where it's in the top 3">SoLV</SortableTh>
            <SortableTh sort={sort} col="top3" align="right">Points in top 3</SortableTh>
            <SortableTh sort={sort} col="top1" align="right" title="Points where it's #1">#1 points</SortableTh>
          </tr>
        </thead>
        <tbody>
          {you && row(you, true)}
          {sort.rows.map((c) => row(c, false))}
        </tbody>
      </table>
    </div>
  );
}
