"use client";

import { useMemo, useState } from "react";
import { Segmented } from "@/components/v2/Segmented";
import { formatNumber } from "@/lib/gsc/core";
import type { KeywordOpportunity } from "@/lib/gsc/types";
import { Key, MARK, Panel, moveBetweenMarks, niceStep, pathOf, useTip, useWidth } from "../kit";
import { splitSmall, treemap } from "../treemap";

/** The Strikers' two charts: the ladder to #1, and a treemap of the pages those keywords are on. */

const sumOf = (items: readonly KeywordOpportunity[], key: "currentClicks" | "potentialClicks" | "uplift" | "impressions") =>
  items.reduce((sum, item) => sum + item[key], 0);

/** Breaks a keyword over at most `lines` lines of `most` characters, so a long one ends in "…". */
function wrapWords(text: string, most: number, lines: number): string {
  const out = [""];
  for (const word of text.split(" ")) {
    const last = out[out.length - 1];
    const next = last ? `${last} ${word}` : word;
    if (next.length <= most || !last) out[out.length - 1] = next;
    else if (out.length < lines) out.push(word);
    else {
      out[out.length - 1] = `${last.slice(0, most - 1)}…`;
      break;
    }
  }
  return out.map((line) => (line.length > most ? `${line.slice(0, most - 1)}…` : line)).join("\n");
}

/** Two charts that share their columns: clicks to gain above, position (a ladder down from #1) below. */
export function StrikersLadder({
  items,
  picked,
  onPick,
  short,
}: {
  items: KeywordOpportunity[];
  picked: string | null;
  onPick: (keyword: string) => void;
  short: boolean;
}) {
  const [order, setOrder] = useState<"gain" | "places">("gain");
  const tip = useTip();

  // The eight with the most to gain. A keyword picked in the table joins them, so both show the same one.
  const best = useMemo(() => [...items].sort((a, b) => b.uplift - a.uplift), [items]);
  const eight = best.slice(0, 8);
  const extra = best.find((item) => item.keyword === picked && !eight.includes(item));
  const shown = extra ? [...eight, extra] : eight;
  if (order === "places") shown.sort((a, b) => a.position - b.position);

  const step = niceStep(Math.max(1, ...shown.map((item) => item.uplift)), 2);
  const size = short ? { top: 18, bar: 30, rung: 13, lines: 2 } : { top: 24, bar: 60, rung: 24, lines: 3 };
  const zero = size.top + size.bar;
  const bottom = zero + 4.5 * size.rung + 8;
  const height = bottom + size.lines * 13 + (short ? 4 : 18);

  return (
    <Panel
      label="Climb to number 1"
      title={`Climb to #1: ${formatNumber(sumOf(items, "currentClicks"))} clicks now, ${formatNumber(sumOf(items, "potentialClicks"))} if all ${formatNumber(items.length)} get there (+${formatNumber(sumOf(items, "uplift"))})`}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-4">
          <Key color="var(--s1)" shape="square">Clicks to gain each month</Key>
          <Key color="var(--acc)" shape="dot">Position now</Key>
          <span>
            The {eight.length} with the most to gain{extra ? ", and your pick" : ""}
          </span>
        </span>
      }
      actions={
        <Segmented
          label="Order"
          size="sm"
          options={[
            { value: "gain", label: "Most to gain" },
            { value: "places", label: "Closest to #1" },
          ]}
          value={order}
          onChange={setOrder}
        />
      }
    >
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto px-4 pb-1.5 pt-0.5">
          <div role="group" aria-label="Clicks to gain and position, for each keyword" className="relative flex min-w-[600px] pl-[46px]" style={{ height }}>
            {/* Each half has its own scale, on the left: clicks above the line, position below it. */}
            <div aria-hidden className="text-[11px] leading-4 text-ink3">
              {[2, 1].map((n) => (
                <span key={n}>
                  <span className="absolute left-0" style={{ top: zero - (n / 2) * size.bar - 8 }}>
                    {short && n === 1 ? "" : formatNumber(n * step)}
                  </span>
                  <span className="absolute left-10 right-0 h-px bg-line" style={{ top: zero - (n / 2) * size.bar }} />
                </span>
              ))}
              {[1, 2, 3, 4, 5].map((n) => (
                <span key={n}>
                  <span className={`absolute left-0 ${n === 1 ? "font-medium text-acc-ink" : ""}`} style={{ top: zero + (n - 1) * size.rung - 8 }}>
                    #{n}
                  </span>
                  {n > 1 && <span className="absolute left-10 right-0 h-0.5 bg-line2" style={{ top: zero + (n - 1) * size.rung - 1 }} />}
                </span>
              ))}
              <span className="absolute left-10 right-0 border-x-[3px] border-line2" style={{ top: zero, height: bottom - zero - 4 }} />
            </div>

            {shown.map((item) => {
              const on = item.keyword === picked;
              const bar = Math.min(size.bar, (item.uplift / (2 * step)) * size.bar);
              const climb = Math.max(0, item.position - 1) * size.rung;
              const places = (item.position - 1).toFixed(1);
              return (
                <button
                  key={item.keyword}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${item.keyword}, at #${item.position.toFixed(1)}, ${places} places to go, ${formatNumber(item.uplift)} clicks to gain each month`}
                  onClick={() => onPick(item.keyword)}
                  {...tip.on({
                    title: item.keyword,
                    about: { query: item.keyword, page: item.page },
                    rows: [
                      ["Clicks to gain", `+${formatNumber(item.uplift)}`],
                      ["Current", formatNumber(item.currentClicks)],
                      ["Potential", formatNumber(item.potentialClicks)],
                      ["Position", `#${item.position.toFixed(1)}`],
                    ],
                  })}
                  className={`${MARK} relative h-full min-w-[62px] flex-1 rounded-md text-center ${on ? "bg-tint" : "hover:bg-raise/60"}`}
                >
                  <span className="absolute inset-x-0 text-xs font-medium leading-4 text-ink" style={{ top: zero - bar - 17 }}>
                    +{formatNumber(item.uplift)}
                  </span>
                  <span className="absolute left-1/2 w-[34px] -translate-x-1/2 rounded-t-[3px] bg-s1" style={{ top: zero - bar, height: bar }} />
                  <span className="absolute left-1/2 w-0.5 -translate-x-1/2 bg-acc" style={{ top: zero, height: climb }} />
                  <span
                    className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel bg-acc"
                    style={{ top: zero + climb, width: short ? 11 : 14, height: short ? 11 : 14 }}
                  />
                  <span className="absolute left-[calc(50%+10px)] rounded-[3px] bg-panel px-0.5 text-[11px] leading-[14px] text-ink" style={{ top: zero + climb - 7 }}>
                    #{item.position.toFixed(1)}
                  </span>
                  <span className="absolute inset-x-px whitespace-pre text-[11px] leading-[13px] text-ink" style={{ top: bottom }}>
                    {wrapWords(item.keyword, shown.length > 8 ? 12 : 14, size.lines)}
                  </span>
                  {!short && (
                    <span className="absolute inset-x-0 text-[11px] leading-[13px] text-ink2" style={{ top: bottom + 3 * 13 + 2 }}>
                      {places} to go
                    </span>
                  )}
                </button>
              );
            })}
            <span aria-hidden className="pointer-events-none absolute left-10 right-0 h-0.5 bg-acc" style={{ top: zero - 1 }} />
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ pages */

export interface PageGroup {
  url: string;
  items: KeywordOpportunity[];
  uplift: number;
  impressions: number;
  /** Average position, weighted by impressions. */
  position: number;
}

/** The keywords grouped by the page they rank with, most clicks to gain first. */
export function groupByPage(items: readonly KeywordOpportunity[]): PageGroup[] {
  const byUrl = new Map<string, KeywordOpportunity[]>();
  for (const item of items) byUrl.set(item.page, [...(byUrl.get(item.page) ?? []), item]);
  return [...byUrl]
    .map(([url, mine]) => {
      const impressions = sumOf(mine, "impressions");
      return {
        url,
        items: mine,
        impressions,
        uplift: sumOf(mine, "uplift"),
        position: impressions ? mine.reduce((sum, item) => sum + item.position * item.impressions, 0) / impressions : 0,
      };
    })
    .sort((a, b) => b.uplift - a.uplift);
}

const RAMP = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
/** Closer to #1 is stronger. */
const level = (position: number): number => (position <= 2.7 ? 4 : position <= 3.3 ? 3 : position <= 4 ? 2 : position <= 4.8 ? 1 : 0);

const letter = (n: number): string => (n < 26 ? String.fromCharCode(65 + n) : `${String.fromCharCode(64 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`);

/** One tile per page: its size is the clicks to gain, and its colour how close its keywords are to #1. */
export function StrikersPages({ groups, picked, onPick }: { groups: PageGroup[]; picked: string | null; onPick: (url: string) => void }) {
  const tip = useTip();
  const [ref, width] = useWidth();
  const height = 400;
  // The long tail shares one tile: drawn one by one, its pages would be specks nobody could read or pick.
  const { tiles, rest } = useMemo(() => {
    const { shown, rest } = splitSmall(groups, (g) => g.uplift, 24);
    const tail: PageGroup | null = rest.length ? { url: "", items: [], uplift: sumOf(rest.flatMap((g) => g.items), "uplift"), impressions: 0, position: 0 } : null;
    const items = [...shown, ...(tail ? [tail] : [])].sort((a, b) => b.uplift - a.uplift);
    return { tiles: treemap(items, (g) => g.uplift, width, height), rest };
  }, [groups, width]);

  let small = 0;
  const tail = tiles.find((tile) => !tile.item.url);
  const drawn = tiles.filter((tile) => tile !== tail).map((tile) => {
    const path = pathOf(tile.item.url);
    const wide = tile.w > 170;
    const lines = Math.ceil((path.length * (wide ? 7.2 : 6.4)) / Math.max(1, tile.w - 16));
    const need = lines * (wide ? 17 : 15) + 33;
    const roomy = tile.w > 84 && tile.h > need;
    return { ...tile, path, wide, roomy, more: roomy && tile.h > need + 36, mark: roomy ? "" : letter(small++) };
  });
  const leftOut = groups.filter((g) => g.uplift <= 0).length;

  return (
    <Panel
      label="Pages by clicks to gain"
      title="Which page to work on first: big and strongly coloured"
      subtitle="Size shows the clicks to gain across every keyword on the page. One edit can lift all of them. Pick a page to see its keywords below."
      actions={
        <span className="flex items-center gap-1.5 text-[11px] text-ink2">
          Average #5
          {RAMP.map((color) => (
            <span key={color} aria-hidden className="h-3 w-[18px] rounded-sm" style={{ backgroundColor: color }} />
          ))}
          Average #2
        </span>
      }
    >
      <div ref={tip.box} className="relative mx-4 mb-2 mt-3">
        <div ref={ref} role="group" aria-label="Pages, biggest gain first. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="relative" style={{ height }}>
          {tail && (
            <span
              className="absolute flex flex-col justify-center overflow-hidden rounded-[7px] border-2 border-panel bg-raise px-2 text-[11px] leading-[14px] text-ink2"
              style={{ left: tail.x, top: tail.y, width: tail.w, height: tail.h, outline: "1px dashed var(--ink3)", outlineOffset: -4 }}
              title={`${formatNumber(rest.length)} smaller pages, ${formatNumber(tail.item.uplift)} clicks to gain in all. They're in the table.`}
            >
              <span className="truncate">{formatNumber(rest.length)} smaller</span>
              <span className="truncate">+{formatNumber(tail.item.uplift)}</span>
            </span>
          )}
          {drawn.map((tile, i) => {
            const g = tile.item;
            const on = g.url === picked;
            const strength = level(g.position);
            const words = `${formatNumber(g.items.length)} ${g.items.length === 1 ? "keyword" : "keywords"}`;
            return (
              <button
                key={g.url}
                type="button"
                data-mark
                tabIndex={on || (!drawn.some((t) => t.item.url === picked) && i === 0) ? 0 : -1}
                aria-pressed={on}
                aria-label={`${tile.path}, ${formatNumber(g.uplift)} clicks to gain across ${words}, average position ${g.position.toFixed(1)}`}
                onClick={() => onPick(g.url)}
                {...tip.on({
                  title: tile.path,
                  about: { page: g.url },
                  rows: [
                    ["Clicks to gain", `+${formatNumber(g.uplift)}`],
                    ["Keywords", formatNumber(g.items.length)],
                    ["Average position", `#${g.position.toFixed(1)}`],
                  ],
                })}
                className={`${MARK} absolute flex flex-col gap-0.5 overflow-hidden rounded-[7px] border-2 border-panel text-left text-xs leading-[1.3] ${tile.roomy ? "p-1.5" : "px-1 py-0.5"}`}
                style={{
                  left: tile.x,
                  top: tile.y,
                  width: tile.w,
                  height: tile.h,
                  backgroundColor: RAMP[strength],
                  color: strength > 2 ? "var(--on-acc)" : "var(--ink)",
                  boxShadow: on ? "inset 0 0 0 2px var(--ink)" : undefined,
                }}
              >
                <span className={`font-medium [overflow-wrap:anywhere] ${tile.wide ? "" : "text-[11px]"}`}>{tile.roomy ? tile.path : tile.mark}</span>
                {tile.roomy && <span className="text-[11px]">+{formatNumber(g.uplift)}</span>}
                {tile.more && (
                  <span className="text-[11px]">
                    {words}, average #{g.position.toFixed(1)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {tip.card}
      </div>
      {(drawn.some((t) => !t.roomy) || leftOut > 0 || rest.length > 0) && (
        <div role="group" aria-label="Smaller pages" className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto px-4 pb-3 pt-1 text-[11px] text-ink2">
          {drawn.some((t) => !t.roomy) && <span>Smaller tiles</span>}
          {drawn
            .filter((t) => !t.roomy)
            .map((t) => (
              <button key={t.item.url} type="button" aria-pressed={t.item.url === picked} onClick={() => onPick(t.item.url)} className="rn-chip">
                <b className="font-medium text-ink">{t.mark}</b>
                {t.path}
                <span>+{formatNumber(t.item.uplift)}</span>
              </button>
            ))}
          {rest.length > 0 && <span>The other {formatNumber(rest.length)} pages with clicks to gain are in the table.</span>}
          {leftOut > 0 && (
            <span>
              {formatNumber(leftOut)} more {leftOut === 1 ? "page has" : "pages have"} nothing to gain. {leftOut === 1 ? "It's" : "They're"} in the table.
            </span>
          )}
        </div>
      )}
    </Panel>
  );
}
