"use client";

import { useEffect, useState } from "react";
import type { TrendItem } from "@/lib/trends/types";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteText } from "@/components/v2/SiteIcon";
import { ItemActions, ItemTitle, TrendBusy, TrendEmpty, isPicked, itemKey, type Picking } from "./parts";
import { momentum, shadeOf, treemap, type Momentum } from "./extra";
import { trendActionItem, type TrendContext } from "./trendActions";

/**
 * Today's trending searches by how fast they're growing: searches an hour since each one started.
 * A map of the fastest twelve, over a table of all of them. It uses the list the Trends source
 * already loaded.
 */

const W = 800;
const H = 400;
const ON_MAP = 12;
const SHADES = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];

const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const hoursText = (n: number) => `${Math.round(n)}h ago`;

const SORT: SortColumns<Momentum> = {
  trend: (m) => m.item.title,
  rate: (m) => m.perHour,
  searches: (m) => m.searches,
  started: (m) => m.hours,
};

export function MomentumView({
  items,
  loading,
  context,
  onAnalyze,
  selected,
  onSelect,
}: Picking & {
  items: TrendItem[];
  loading: boolean;
  context: TrendContext;
  onAnalyze: (item: TrendItem) => void;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    void Promise.resolve().then(() => setNow(Date.now()));
  }, []);
  const rows = now === null ? [] : momentum(items, now);
  const sort = useTableSort(rows, SORT);

  if (now === null || (loading && items.length === 0)) return <TrendBusy label="Loading trending searches" />;
  if (!rows.length) {
    return <TrendEmpty>{context.keyword ? "Momentum needs today's trending list. Clear the keyword on the Trends tab to load it." : "Nothing to show yet."}</TrendEmpty>;
  }
  const fastest = rows.slice(0, ON_MAP);
  const tiles = treemap(fastest.map((m) => m.perHour), W, H);

  return (
    <>
      <section aria-labelledby="momentum" className="rounded-lg border border-line bg-panel text-xs">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2">
          <h2 id="momentum" className="font-semibold text-ink">
            The {fastest.length} fastest of {rows.length} trending searches
          </h2>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-ink2">
            Color: total searches. Fewer
            {SHADES.map((shade) => (
              <span key={shade} aria-hidden className="h-3 w-[18px] rounded-sm border border-line" style={{ background: shade }} />
            ))}
            More
          </span>
        </div>
        <div className="overflow-x-auto p-1.5">
          <div className="relative min-w-[560px]" style={{ height: H }}>
            {tiles.map((tile) => {
              const { item, perHour, searches, hours } = fastest[tile.index];
              const on = isPicked(item, selected);
              const shade = shadeOf(searches);
              const name = `${item.title}: ${whole(perHour)} searches an hour, ${item.metric ?? `${whole(searches)} searches`}, started ${hoursText(hours)}`;
              return (
                <button
                  key={itemKey(item)}
                  type="button"
                  aria-pressed={on}
                  aria-label={name}
                  title={name}
                  onClick={() => onSelect?.(item)}
                  className={`absolute flex cursor-pointer flex-col items-start overflow-hidden rounded-[5px] border-2 px-2 py-1.5 text-left leading-4 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-acc ${on ? "border-ink" : "border-transparent"} ${shade > 2 ? "text-on-acc" : "text-ink"}`}
                  style={{
                    left: `calc(${(tile.x / W) * 100}% + 2px)`,
                    top: tile.y + 2,
                    width: `calc(${(tile.w / W) * 100}% - 4px)`,
                    height: tile.h - 4,
                    background: SHADES[shade],
                  }}
                >
                  {/* The full name is always in the label and on hover. The rate shows where there's room for both. */}
                  <span className={`max-w-full font-semibold ${tile.h > 70 && tile.w > 80 ? "line-clamp-2" : "truncate"}`}>{item.title}</span>
                  {tile.h > 60 && tile.w > 90 && <span className="max-w-full truncate text-[11px] tabular-nums">{whole(perHour)} an hour</span>}
                </button>
              );
            })}
          </div>
        </div>
        <p className="px-4 pb-2.5 text-[11px] text-ink2">Size is searches an hour since each one started. Google gives rounded totals, so treat these as estimates.</p>
      </section>

      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[640px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="trend">Trend</SortableTh>
                <SortableTh sort={sort} col="rate" align="right" className="text-right">Searches an hour</SortableTh>
                <SortableTh sort={sort} col="searches" align="right" className="text-right">Signal</SortableTh>
                <SortableTh sort={sort} col="started" align="right" className="text-right">Started</SortableTh>
                <th scope="col" className="w-60 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sort.rows.map(({ item, perHour, searches, hours }) => (
                <tr key={itemKey(item)} className={`group ${isPicked(item, selected) ? "[&>td]:bg-tint" : ""}`}>
                  <td>
                    {onSelect ? <ItemTitle item={item} selected={selected} onSelect={onSelect} className="font-medium" /> : <SiteText untrusted>{item.title}</SiteText>}
                  </td>
                  <td className="text-right tabular-nums">{whole(perHour)}</td>
                  <td className="text-right whitespace-nowrap text-ink2 tabular-nums">{item.metric ?? whole(searches)}</td>
                  <td className="text-right whitespace-nowrap text-ink2 tabular-nums">{hoursText(hours)}</td>
                  <td>
                    <ItemActions item={item} onAnalyze={onAnalyze} actionItem={() => trendActionItem(item, context)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
