"use client";

import { useMemo } from "react";
import { Key, MARK, Panel, moveBetweenMarks, useTip, type TipInfo } from "@/components/reports/kit";
import type { PromptCategory } from "@/lib/geo/types";
import { formatNumber } from "@/lib/reports/meta";
import { difficultyText, levelOf, rowsOf, trendText, type Level, type Row } from "./model";
import { GAP, HEAD, figureOf, labelOf, layoutPromptMap, type MapTile } from "./mapLayout";
import { useBox } from "./useBox";

/**
 * The prompts as a treemap. A label shows only when all of it fits, and pointing at a tile or tabbing to
 * it shows the whole prompt with its numbers. The table under the map has every prompt, including the
 * ones with no volume.
 *
 * Picking a category zooms into it, like the chips above the map. Nothing here makes a request.
 */

const SHADE: Record<Level | "none", { fill: string; ink: string }> = {
  Easy: { fill: "var(--h1)", ink: "var(--ink)" },
  Medium: { fill: "var(--h2)", ink: "var(--ink)" },
  Hard: { fill: "var(--h3)", ink: "var(--on-acc)" },
  none: { fill: "var(--h0)", ink: "var(--ink)" },
};

const monthly = (n: number) => `${formatNumber(n)} AI searches a month`;

export function PromptMap({
  categories,
  zoomed,
  picked,
  onPick,
  onCategory,
}: {
  /** The ones to draw: all of them, or the one that's open. */
  categories: readonly PromptCategory[];
  zoomed: boolean;
  picked: string | null;
  onPick: (row: Row) => void;
  /** Opens a category, or goes back to all of them (null). */
  onCategory: (name: string | null) => void;
}) {
  const { ref, size, measure } = useBox();
  const tip = useTip();
  const map = useMemo(() => layoutPromptMap(categories, size.w, size.h, measure), [categories, size.w, size.h, measure]);

  const rows = useMemo(() => rowsOf(categories), [categories]);
  const volume = (category: PromptCategory) => category.cards.reduce((sum, c) => sum + (c.aiSearchVolume ?? 0), 0);
  const total = categories.reduce((sum, c) => sum + volume(c), 0);
  const top = [...categories].sort((a, b) => (map.equal ? b.cards.length - a.cards.length : volume(b) - volume(a)))[0];
  const title = !top
    ? "Prompts"
    : zoomed
      ? `${top.name}: ${rows.length} prompt${rows.length === 1 ? "" : "s"}`
      : map.equal
        ? `${top.name} has the most prompts: ${top.cards.length} of ${rows.length}`
        : `${top.name} gets the most: ${Math.round((volume(top) / Math.max(1, total)) * 100)}% of the AI volume`;

  const tipOf = (tile: MapTile): TipInfo => {
    if (tile.rows.length > 1) {
      const some = tile.rows.slice(0, 5);
      return {
        title: `${tile.rows.length} more in ${tile.category}`,
        rows: some.map((r) => [r.card.prompt, r.card.aiSearchVolume == null ? "—" : formatNumber(r.card.aiSearchVolume)]),
        note: tile.rows.length > some.length ? `and ${tile.rows.length - some.length} smaller. They’re all in the table.` : "They’re all in the table.",
      };
    }
    const { card } = tile.rows[0];
    const trend = trendText(card);
    return {
      title: card.prompt,
      rows: [
        ["AI search volume", card.aiSearchVolume == null ? "None" : formatNumber(card.aiSearchVolume)],
        ...(trend ? ([["Trend", trend]] as [string, string][]) : []),
        ["Difficulty", difficultyText(card)],
      ],
    };
  };
  const nameOf = (tile: MapTile): string => {
    if (tile.rows.length > 1) return `${tile.rows.length} more in ${tile.category}, with ${monthly(tile.rows.reduce((sum, r) => sum + (r.card.aiSearchVolume ?? 0), 0))} between them. Shows the first one.`;
    const { card } = tile.rows[0];
    return `${card.prompt}, ${card.aiSearchVolume == null ? "no AI search volume" : monthly(card.aiSearchVolume)}, difficulty ${difficultyText(card)}`;
  };

  // One Tab stop for the tiles: the picked one, or the first. The arrow keys move between them.
  const entry = (map.tiles.find((t) => t.rows.some((r) => r.key === picked)) ?? map.tiles[0])?.key;
  const levels = new Set(rows.map((r) => levelOf(r.card.difficulty)));

  return (
    <Panel
      label="Prompts by category and AI search volume"
      title={title}
      subtitle={`${map.equal ? "Tiles are the same size because AI search volume is missing." : "A bigger tile has more AI searches a month."} Pick a category’s name to zoom ${zoomed ? "out" : "in"}.`}
      actions={
        <>
          <Key color={SHADE.Easy.fill} shape="square">Easy, under 30</Key>
          <Key color={SHADE.Medium.fill} shape="square">Medium, 30 to 59</Key>
          <Key color={SHADE.Hard.fill} shape="square">Hard, 60 and over</Key>
          {levels.has(null) && <Key color={SHADE.none.fill} shape="square">Not known</Key>}
        </>
      }
    >
      <div className="px-4 pt-2 pb-3">
        <div
          ref={tip.box}
          className="relative"
          onKeyDown={(e) => {
            if (e.key === "Escape") tip.hide();
          }}
        >
          <div ref={ref} role="group" aria-label="Prompts. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="relative h-[max(300px,calc(var(--page-h)-440px))] overflow-hidden select-none">
            {map.categories.map((c) => {
              if (c.heading === "none") return null;
              const all = map.equal ? `${c.count} prompts` : monthly(c.volume);
              return (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => {
                    tip.hide();
                    onCategory(zoomed ? null : c.name);
                  }}
                  {...tip.on({ title: c.name, rows: [["Prompts", String(c.count)], ...(map.equal ? [] : ([["AI searches a month", formatNumber(c.volume)]] as [string, string][]))] })}
                  aria-label={`${zoomed ? "Show all categories. Now showing" : "Zoom into"} ${c.name}, ${all}`}
                  style={{ left: c.x, top: c.y, width: c.w - GAP * 2, height: HEAD }}
                  className={`absolute flex items-center justify-between gap-1.5 rounded px-1.5 text-left text-xs leading-none text-ink hover:text-acc-ink focus-visible:-outline-offset-2! ${MARK}`}
                >
                  {c.heading !== "blank" && <span className="truncate font-semibold">{c.name}</span>}
                  {c.heading === "full" && <span className="shrink-0 text-[11px] text-ink2">{map.equal ? c.count : figureOf(rowsOf(categories.filter((x) => x.name === c.name)), false)}</span>}
                </button>
              );
            })}
            {map.tiles.map((tile) => {
              const on = tile.rows.some((r) => r.key === picked);
              const level = tile.rows.length === 1 ? (levelOf(tile.rows[0].card.difficulty) ?? "none") : "none";
              const figure = figureOf(tile.rows, map.equal);
              const large = tile.fit === "large";
              return (
                <button
                  key={tile.key}
                  type="button"
                  data-mark
                  data-fit={tile.fit}
                  tabIndex={tile.key === entry ? 0 : -1}
                  aria-pressed={on}
                  aria-label={nameOf(tile)}
                  onClick={() => onPick(tile.rows.find((r) => r.key === picked) ?? tile.rows[0])}
                  {...tip.on(tipOf(tile))}
                  style={{
                    left: tile.x,
                    top: tile.y,
                    width: Math.max(1, tile.w - GAP),
                    height: Math.max(1, tile.h - GAP),
                    background: SHADE[level].fill,
                    color: SHADE[level].ink,
                    borderColor: on ? "var(--ink)" : tile.rows.length > 1 ? "var(--line2)" : "transparent",
                  }}
                  className={`absolute flex flex-col items-start justify-between overflow-hidden rounded-md border-2 text-left ${tile.fit === "none" ? "" : "px-1.5 py-[3px]"} ${large ? "gap-0.5 text-[13px] leading-[17px]" : "text-[11px] leading-[13px]"} ${MARK}`}
                >
                  {tile.fit !== "none" && (
                    <span>
                      {labelOf(tile.rows)}
                      {tile.fit === "small" && figure && <span className="font-medium"> {figure}</span>}
                    </span>
                  )}
                  {large && figure && <span className="font-medium">{figure}</span>}
                </button>
              );
            })}
          </div>
          {tip.card}
        </div>
        {map.missing > 0 && (
          <p className="pt-2 text-[11px] leading-4 text-ink2">
            {map.missing === 1 ? "1 prompt has" : `${map.missing} prompts have`} no AI search volume, so {map.missing === 1 ? "it’s" : "they’re"} only in the table.
          </p>
        )}
      </div>
    </Panel>
  );
}
