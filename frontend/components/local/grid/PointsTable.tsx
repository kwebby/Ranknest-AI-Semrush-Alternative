"use client";

/** Every point of the scan as a row, next to the map: rank, change, distance and who leads there. Synced with the pins (hover and choose). */

import { useMemo } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { directionOf, pointName } from "@/lib/local/grid/geometry";
import { rankAt } from "@/lib/local/grid/metrics";
import { NOT_FOUND_RANK, type GridRunData } from "@/lib/local/grid/types";
import { kmBetween } from "@/lib/local/place";
import { RankBadge } from "./Inspector";

export interface PointRow {
  key: string;
  name: string;
  order: number;
  rank: number | null | undefined;
  was: number | null | undefined;
  km: number;
  dir: string;
  leader: string;
  leaderIsYou: boolean;
}

export function pointRows(data: GridRunData, subject: string, from: GridRunData | null, youCid: string): PointRow[] {
  const before = from ? new Map(from.points.map((p) => [p.key, p])) : null;
  return data.points.map((p, i) => {
    const old = before?.get(p.key);
    const lead = p.cids?.[0] || null;
    return {
      key: p.key,
      name: pointName(p, data.shape),
      order: data.shape === "circle" ? i : p.row * 100 + p.col,
      rank: rankAt(p, subject),
      was: old ? rankAt(old, subject) : undefined,
      km: kmBetween(data.center, p),
      dir: directionOf(data.center, p),
      leader: lead ? (data.places[lead]?.name ?? "Unknown place") : p.cids?.length ? "A place without an id" : p.cids ? "Nobody" : "—",
      leaderIsYou: lead === youCid,
    };
  }).sort((a, b) => a.order - b.order);
}

const sortRank = (r: number | null | undefined): number => (r === undefined ? 99 : r ?? NOT_FOUND_RANK);

function Change({ now, was }: { now: number | null | undefined; was: number | null | undefined }) {
  if (now === undefined || was === undefined) return <span className="text-ink3">—</span>;
  const a = was ?? NOT_FOUND_RANK, b = now ?? NOT_FOUND_RANK;
  if (a === b) return <span className="text-ink2">Same</span>;
  const better = b < a;
  const Icon = better ? ArrowUp : ArrowDown;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${better ? "text-ok" : "text-bad"}`}>
      <Icon className="size-3" aria-hidden />
      {was === null ? "New in top 20" : now === null ? "Left top 20" : `${Math.abs(a - b)} ${better ? "up" : "down"}`}
    </span>
  );
}

export function PointsTable({
  rows,
  who,
  compared,
  selectedKey,
  hoverKey,
  onSelect,
  onHover,
  scrollClass,
}: {
  rows: PointRow[];
  who: string;
  compared: string | null;
  selectedKey: string | null;
  hoverKey: string | null;
  onSelect: (key: string) => void;
  onHover: (key: string | null) => void;
  /** A height limit: the table scrolls in its own box with the header kept in view. */
  scrollClass?: string;
}) {
  const columns = useMemo(
    () => ({
      point: (r: PointRow) => r.order,
      rank: (r: PointRow) => sortRank(r.rank),
      change: { value: (r: PointRow) => (r.rank === undefined || r.was === undefined ? 0 : sortRank(r.was) - sortRank(r.rank)), first: "desc" as const },
      km: (r: PointRow) => r.km,
      leader: (r: PointRow) => r.leader,
    }),
    [],
  );
  const sort = useTableSort(rows, columns);
  return (
    <div className={scrollClass ? `${scrollClass} overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel` : "overflow-x-auto"}>
      <table className="rn-tbl w-full">
        <caption className="sr-only">Every point of the scan, with {who}&apos;s rank there</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="point">Point</SortableTh>
            <SortableTh sort={sort} col="rank">{who === "You" ? "Your rank" : `${who}'s rank`}</SortableTh>
            {compared && <SortableTh sort={sort} col="change">Since {compared}</SortableTh>}
            <SortableTh sort={sort} col="km" align="right">Distance</SortableTh>
            <th scope="col">Direction</th>
            <SortableTh sort={sort} col="leader">#1 there</SortableTh>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((r) => (
            <tr
              key={r.key}
              onMouseEnter={() => onHover(r.key)}
              onMouseLeave={() => onHover(null)}
              className={`${selectedKey === r.key ? "bg-tint" : hoverKey === r.key ? "bg-raise" : ""}`}
            >
              <td>
                <button type="button" className="rounded-sm text-left text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc" onClick={() => onSelect(r.key)} onFocus={() => onHover(r.key)} onBlur={() => onHover(null)} aria-pressed={selectedKey === r.key}>
                  {r.name}
                </button>
              </td>
              <td>{r.rank === undefined ? <span className="text-ink2">No result</span> : <span className="inline-flex items-center gap-2"><RankBadge rank={r.rank} />{r.rank === null ? <span className="text-ink2">Not in top 20</span> : null}</span>}</td>
              {compared && <td><Change now={r.rank} was={r.was} /></td>}
              <td className="text-right tabular-nums">{r.km < 0.05 ? "—" : r.km < 1 ? `${Math.round(r.km * 1000)} m` : `${r.km.toFixed(1)} km`}</td>
              <td>{r.dir || "Centre"}</td>
              <td className="max-w-[260px] truncate">
                {r.leader}
                {r.leaderIsYou && <span className="rn-tag ml-1.5">You</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
