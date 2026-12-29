"use client";

import { useMemo } from "react";
import { formatNumber } from "@/lib/gsc/core";
import type { DimensionRow } from "@/lib/gsc/types";
import { MAP_COLUMNS, MAP_ROWS, MAP_TILES, countryName, splitByTile } from "../countries";
import { MARK, moveBetweenMarks, useTip } from "../kit";

/**
 * Clicks by country, as a world map with one tile per country, each roughly where it is on a map. It's
 * drawn from the list in countries.ts, so nothing is downloaded. Countries without a tile, and visits
 * from an unknown region, are listed under it, so every click in the table is also here.
 */

const RAMP = ["var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];

/** 0 is no clicks. 1 to 4 compare with the busiest country, stretched so small countries still differ. */
function level(clicks: number, most: number): number {
  if (clicks <= 0) return 0;
  const t = Math.pow(clicks / most, 0.4);
  return t > 0.9 ? 4 : t > 0.5 ? 3 : t > 0.34 ? 2 : 1;
}

/** Fits a narrow tile: 8,912 in full, then 12k and 1.2M. */
const short = (n: number): string =>
  n < 10_000 ? formatNumber(n) : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;

export function WorldTiles({ data, picked, onPick }: { data: DimensionRow[]; picked: string | null; onPick: (key: string) => void }) {
  const tip = useTip();
  const { onMap, others } = useMemo(() => splitByTile(data), [data]);
  const most = Math.max(1, ...data.map((row) => row.clicks));
  const withData = new Set(onMap.map(({ tile }) => tile.code));
  const total = data.reduce((sum, row) => sum + row.clicks, 0);
  const elsewhere = others.reduce((sum, row) => sum + row.clicks, 0);
  const tabStop = onMap.some(({ row }) => row.key === picked) ? picked : onMap[0]?.row.key;

  const info = (row: DimensionRow) => ({
    title: countryName(row.key),
    rows: [
      ["Clicks", formatNumber(row.clicks)],
      ["Impressions", formatNumber(row.impressions)],
      ["CTR", `${(100 * row.ctr).toFixed(2)}%`],
      ["Position", row.position.toFixed(1)],
    ] as [string, string][],
  });
  const words = (row: DimensionRow) =>
    `${countryName(row.key)}, ${formatNumber(row.clicks)} clicks, ${formatNumber(row.impressions)} impressions, ${(100 * row.ctr).toFixed(2)}% CTR, position ${row.position.toFixed(1)}`;

  return (
    <div className="px-4 py-2.5">
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto">
          <div
            role="group"
            aria-label={`World map of clicks by country, one tile for each country. ${onMap.length} have data. Use the arrow keys to move between them, most clicks first.`}
            onKeyDown={moveBetweenMarks}
            className="grid min-w-[800px] gap-[3px] p-0.5"
            style={{ gridTemplateColumns: `repeat(${MAP_COLUMNS}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${MAP_ROWS}, 24px)` }}
          >
            {onMap.map(({ tile, row }) => {
              const strength = level(row.clicks, most);
              const on = row.key === picked;
              return (
                <button
                  key={tile.code}
                  type="button"
                  data-mark
                  tabIndex={row.key === tabStop ? 0 : -1}
                  aria-pressed={on}
                  aria-label={words(row)}
                  onClick={() => onPick(row.key)}
                  {...tip.on(info(row))}
                  className={`${MARK} flex min-w-0 flex-col items-center justify-center rounded-[4px] text-[11px] leading-[11px] tabular-nums`}
                  style={{
                    gridColumn: tile.column,
                    gridRow: tile.row,
                    backgroundColor: `var(--h${strength})`,
                    color: strength > 2 ? "var(--on-acc)" : "var(--ink)",
                    boxShadow: on ? "0 0 0 2px var(--ink)" : undefined,
                  }}
                >
                  <span className="font-medium">{tile.code}</span>
                  <span>{short(row.clicks)}</span>
                </button>
              );
            })}
            {MAP_TILES.filter((tile) => !withData.has(tile.code)).map((tile) => (
              <span
                key={tile.code}
                aria-hidden
                onPointerEnter={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  tip.showAt(r.left + r.width / 2, r.top, r.bottom, { title: countryName(tile.key), note: "No clicks" });
                }}
                onPointerLeave={tip.hide}
                className="flex items-center justify-center rounded-[4px] text-[11px] text-ink2"
                style={{ gridColumn: tile.column, gridRow: tile.row, backgroundColor: "var(--h0)" }}
              >
                {tile.code}
              </span>
            ))}
          </div>
        </div>
        {tip.card}
      </div>

      {others.length > 0 && (
        <div role="group" aria-label="Other countries" className="mt-2.5 border-t border-line pt-2.5 text-xs">
          <h3 className="font-medium text-ink">
            Other countries{" "}
            <span className="font-normal text-ink2">
              ({formatNumber(elsewhere)} {elsewhere === 1 ? "click" : "clicks"}, not on the map)
            </span>
          </h3>
          <div className="mt-1.5 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto p-0.5">
            {others.map((row, i) => (
              <button key={`${row.key} ${i}`} type="button" aria-pressed={row.key === picked} aria-label={words(row)} title={words(row)} onClick={() => onPick(row.key)} className="rn-chip">
                {countryName(row.key)}
                <span className="tabular-nums">{formatNumber(row.clicks)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-ink2">
        <span>
          {formatNumber(total)} clicks from {formatNumber(data.length)} {data.length === 1 ? "country" : "countries"}. Plain tiles have no clicks in this range.
        </span>
        <span className="flex items-center gap-1.5">
          Fewer clicks
          {RAMP.map((color) => (
            <span key={color} aria-hidden className="h-3 w-[18px] rounded-sm" style={{ backgroundColor: color }} />
          ))}
          More
        </span>
      </div>
    </div>
  );
}
