"use client";

import { useMemo } from "react";
import { Blank } from "@/components/serp/parts";
import { logScale } from "@/components/domain/positions";
import { Key, MARK, Panel, moveBetweenMarks, useTip, useWidth } from "@/components/reports/kit";
import { splitSmall, treemap } from "@/components/reports/treemap";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { KeywordRow } from "@/lib/keywords/types";
import { WIN_KD, WIN_VOLUME, easeLevel, isWin, shortName, type Topic } from "./keywords";

/**
 * Keyword Research's two extra views: the easy wins, and the keywords by topic. Both draw the keywords
 * the filters have left, and the table stays under each. Neither asks for anything, and neither links
 * to the SERP Analyzer: opening it with a keyword starts a paid run.
 */

interface ViewProps {
  rows: KeywordRow[];
  volumeOf: (row: KeywordRow) => number;
  /** The picked keyword. */
  picked: string | null;
  onPick: (row: KeywordRow) => void;
}

const HEIGHT = 270;
const INSET = 16;
/** The most dots the map draws: enough to see the shape without slowing the page down. */
const MOST_DOTS = 300;
const TOP = 8;

export function EasyWins({ rows, volumeOf, picked, onPick, onFilter }: ViewProps & { /** Limits the table to the same two rules. */ onFilter: () => void }) {
  const [box, width] = useWidth();
  const tip = useTip();

  const { drawn, wins, left } = useMemo(() => {
    const scored = rows.filter((r) => r.difficulty !== null && volumeOf(r) > 0);
    const byVolume = [...scored].sort((a, b) => volumeOf(b) - volumeOf(a) || (a.keyword < b.keyword ? -1 : 1));
    const found = byVolume.filter((r) => isWin(r.difficulty, volumeOf(r)));
    const others = byVolume.filter((r) => !isWin(r.difficulty, volumeOf(r)));
    // Every easy win comes first, then the most searched of the rest.
    const shown = [...found, ...others].slice(0, MOST_DOTS);
    return { drawn: shown, wins: found, left: scored.length - shown.length };
  }, [rows, volumeOf]);

  const up = logScale([...drawn.map(volumeOf), WIN_VOLUME]);
  const x = (kd: number) => INSET + (Math.max(0, Math.min(100, kd)) / 100) * (width - INSET * 2);
  const y = (volume: number) => INSET + (1 - up.at(volume) / 100) * (HEIGHT - INSET * 2);
  const entry = drawn.find((r) => r.keyword === picked) ?? drawn[0];
  // Back to front, so the numbered ones and the picked one are on top.
  const order = useMemo(() => [...drawn].reverse(), [drawn]);

  return (
    <div className="flex flex-wrap items-stretch gap-3">
      <Panel
        title={`${wins.length} easy ${wins.length === 1 ? "win" : "wins"} among ${formatNumber(rows.length)} ${rows.length === 1 ? "keyword" : "keywords"}`}
        subtitle={`Easy wins have a difficulty of ${WIN_KD} or less, and ${compactNumber(WIN_VOLUME)} or more searches a month.${left > 0 ? ` The map shows the ${formatNumber(drawn.length)} with the most searches.` : ""}`}
        actions={
          <>
            <Key shape="ring" color="var(--acc)">Easy win</Key>
            <Key shape="dot" color="var(--s1)">Other keyword</Key>
          </>
        }
        className="flex-[3_1_480px]"
      >
        <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-x-2 gap-y-1 px-4 py-3 text-[11px] leading-4 text-ink3">
          <div aria-hidden className="relative" style={{ height: HEIGHT }}>
            {up.ticks.map((t) => (
              <span key={t} className="absolute right-0 -translate-y-1/2 tabular-nums" style={{ top: y(t) }}>
                {compactNumber(t)}
              </span>
            ))}
          </div>
          <div ref={tip.box} className="relative min-w-0">
            <div ref={box} className="relative overflow-hidden rounded-md border border-line bg-sunk" style={{ height: HEIGHT }}>
              {width > 0 && (
                <>
                  <div aria-hidden className="absolute bg-tint opacity-70" style={{ left: 0, top: 0, width: x(WIN_KD), height: y(WIN_VOLUME) }} />
                  <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0">
                    {up.ticks.map((t) => (
                      <line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} className="stroke-line" />
                    ))}
                  </svg>
                  <span aria-hidden className="absolute left-2 top-1.5 text-acc-ink">
                    Easy wins
                  </span>
                  <div role="group" aria-label="Keywords by difficulty and searches. Further left is easier, and higher is searched more." onKeyDown={moveBetweenMarks}>
                    {order.map((r) => {
                      const volume = volumeOf(r);
                      const kd = r.difficulty ?? 0;
                      const n = wins.indexOf(r) + 1;
                      const on = r.keyword === picked;
                      const numbered = n > 0 && n <= TOP;
                      return (
                        <button
                          key={r.keyword}
                          type="button"
                          data-mark
                          tabIndex={entry === r ? 0 : -1}
                          aria-pressed={on}
                          aria-label={`${r.keyword}: difficulty ${kd}, ${formatNumber(volume)} searches a month${n ? ", easy win" : ""}`}
                          onClick={() => onPick(r)}
                          {...tip.on({
                            title: r.keyword,
                            rows: [
                              ["Difficulty", String(kd)],
                              ["Searches", formatNumber(volume)],
                            ],
                          })}
                          className={`absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full ${on ? "z-[2]" : numbered ? "z-[1]" : ""} ${MARK}`}
                          style={{ left: x(kd), top: y(volume) }}
                        >
                          <span
                            aria-hidden
                            className={`flex items-center justify-center rounded-full border-2 text-[11px] leading-none font-semibold ${numbered ? "size-5" : "size-3"} ${on ? "border-ink bg-acc text-on-acc" : n ? "border-acc bg-panel text-ink" : "border-panel bg-s1"}`}
                          >
                            {numbered ? n : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
            {tip.card}
          </div>
          <span />
          <div aria-hidden className="relative h-4">
            {width > 0 &&
              [0, WIN_KD, 60, 100].map((t) => (
                <span key={t} className="absolute -translate-x-1/2 tabular-nums" style={{ left: x(t) }}>
                  {t}
                </span>
              ))}
          </div>
          <span />
          <p className="text-ink2">Across: difficulty (KD), easier on the left. Up: searches a month, on a logarithmic scale.</p>
        </div>
      </Panel>

      <Panel title="Start with these" actions={<span className="text-[11px] text-ink2">most searches first</span>} className="flex flex-[1_1_230px] flex-col">
        {wins.length ? (
          <ol className="min-h-0 grow text-xs">
            {wins.slice(0, TOP).map((r, i) => {
              const on = r.keyword === picked;
              return (
                <li key={r.keyword} className="border-t border-line first:border-t-0">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onPick(r)}
                    className={`flex w-full cursor-pointer items-start gap-2.5 px-4 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-sunk"}`}
                  >
                    <span className="w-3 shrink-0 text-ink2">{i + 1}</span>
                    <span className="min-w-0">
                      <span className="block font-medium text-ink [overflow-wrap:anywhere]">{r.keyword}</span>
                      <span className="block text-[11px] leading-4 text-ink2">
                        {formatNumber(volumeOf(r))} searches, KD {r.difficulty}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="grow px-4 py-4 text-xs leading-[18px] text-ink2">No keyword passes both limits with these filters.</p>
        )}
        <div className="border-t border-line px-4 py-2">
          <button type="button" onClick={onFilter} className="rn-btn w-full">
            Filter the table to these limits
          </button>
        </div>
      </Panel>
    </div>
  );
}

/** What Easy wins says for a platform without difficulty scores. */
export function NoDifficulty({ platform, plural, onTopics }: { platform: string; plural: boolean; onTopics: () => void }) {
  return (
    <Blank
      title={`${platform} ${plural ? "have" : "has"} no difficulty score`}
      action={
        <button type="button" onClick={onTopics} className="rn-btn mt-1">
          See topics by volume
        </button>
      }
    >
      Easy wins need a difficulty score. Google and Bing have one. AI and Amazon only have search volume.
    </Blank>
  );
}

const MAP_HEIGHT = 290;
/** Room for each topic's name, above its tiles. */
const HEAD = 24;
const TILES = 26;

/** Whether a name fits in a tile, at about 6.4 px a letter and 14 px a line. */
function fits(name: string, w: number, h: number): boolean {
  const longest = Math.max(0, ...name.split(" ").map((word) => word.length)) * 6.4;
  return longest <= w && Math.ceil((name.length * 6.4) / Math.max(1, w)) * 14 <= h;
}

export function TopicMap({
  topics,
  seed,
  volumeOf,
  scored,
  topic,
  onTopic,
  picked,
  onPick,
}: {
  topics: Topic[];
  seed: string;
  /** Colours the tiles by difficulty. Off for platforms without one. */
  scored: boolean;
  /** The topic the table is limited to. */
  topic: string | null;
  onTopic: (key: string | null) => void;
} & Omit<ViewProps, "rows">) {
  const [box, width] = useWidth();
  const tip = useTip();

  const blocks = useMemo(
    () =>
      treemap(topics, (t) => t.volume, width, MAP_HEIGHT).map((block) => {
        const { shown, rest } = splitSmall(block.item.rows, volumeOf, TILES, 0.012);
        const tiles: { row: KeywordRow | null; more: number; volume: number }[] = shown.map((row) => ({ row, more: 0, volume: volumeOf(row) }));
        if (rest.length) tiles.push({ row: null, more: rest.length, volume: rest.reduce((sum, r) => sum + volumeOf(r), 0) });
        return { ...block, tiles: treemap(tiles, (t) => t.volume, block.w, Math.max(8, block.h - HEAD)) };
      }),
    [topics, width, volumeOf],
  );
  const first = blocks[0]?.tiles.find((t) => t.item.row)?.item.row?.keyword;
  const entry = blocks.some((b) => b.tiles.some((t) => t.item.row?.keyword === picked)) ? picked : first;

  return (
    <Panel
      title={`${topics.length} ${topics.length === 1 ? "topic" : "topics"}, sized by searches a month`}
      subtitle="Grouped by the first word each keyword adds to your seed. Tile names leave out the seed keyword. Press a topic’s name to limit the table to it."
      actions={
        scored ? (
          <span className="flex items-center gap-1.5 text-[11px] text-ink2">
            Harder
            {[0, 1, 2, 3, 4].map((level) => (
              <span key={level} aria-hidden className="h-3 w-4 rounded-[2px] border border-line2" style={{ backgroundColor: `var(--h${level})` }} />
            ))}
            Easier
          </span>
        ) : null
      }
    >
      <div className="px-4 py-3">
        <div ref={tip.box} className="relative">
          <div ref={box} className="relative" style={{ height: MAP_HEIGHT }} role="group" aria-label="Keywords by topic" onKeyDown={moveBetweenMarks}>
            {blocks.map((block) => {
              const { item: t } = block;
              const only = topic === t.key;
              return (
                <div key={t.key} className="absolute" style={{ left: block.x, top: block.y, width: block.w, height: block.h }}>
                  <button
                    type="button"
                    aria-pressed={only}
                    aria-label={`${t.label}: ${t.rows.length} ${t.rows.length === 1 ? "keyword" : "keywords"}, ${formatNumber(t.volume)} searches a month. ${only ? "Show every topic in the table" : "Show only this topic in the table"}`}
                    title={`${t.label}: ${t.rows.length} ${t.rows.length === 1 ? "keyword" : "keywords"}, ${formatNumber(t.volume)} searches a month`}
                    onClick={() => onTopic(only ? null : t.key)}
                    className={`absolute left-0 right-1 top-0 cursor-pointer truncate rounded-sm px-1 text-left text-[11px] leading-5 text-ink hover:bg-raise focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-acc ${only ? "bg-tint" : ""}`}
                  >
                    <span className="font-semibold">{t.label}</span> <span className="text-ink2">{compactNumber(t.volume)}</span>
                  </button>
                  {block.tiles.map((tile) => {
                    const { row, more, volume } = tile.item;
                    const place = { left: tile.x, top: tile.y + HEAD, width: tile.w, height: tile.h };
                    if (!row) {
                      return (
                        <span key="more" className="absolute" style={place} title={`${more} smaller keywords, ${formatNumber(volume)} searches a month. They’re in the table.`}>
                          <span className="absolute inset-0 mb-[3px] mr-[3px] flex items-center justify-center overflow-hidden rounded border border-dashed border-line2 text-[11px] text-ink2">
                            {tile.w > 46 && tile.h > 20 ? `+${more}` : null}
                          </span>
                        </span>
                      );
                    }
                    const level = scored ? (easeLevel(row.difficulty) ?? 0) : 1;
                    const on = row.keyword === picked;
                    const name = shortName(row.keyword, seed);
                    const named = fits(name, tile.w - 18, tile.h - 10);
                    const kd = scored && row.difficulty !== null ? row.difficulty : null;
                    return (
                      <button
                        key={row.keyword}
                        type="button"
                        data-mark
                        tabIndex={entry === row.keyword ? 0 : -1}
                        aria-pressed={on}
                        aria-label={`${row.keyword}: ${formatNumber(volume)} searches a month${kd === null ? "" : `, difficulty ${kd}`}`}
                        onClick={() => onPick(row)}
                        {...tip.on({
                          title: row.keyword,
                          rows: [["Searches", formatNumber(volume)], ...(kd === null ? [] : [["Difficulty", String(kd)] as [string, string]])],
                        })}
                        className={`absolute ${MARK}`}
                        style={place}
                      >
                        <span
                          aria-hidden
                          // No border of its own, and padding only around a name, so the thinnest tiles keep to their size.
                          className={`absolute inset-0 mb-[2px] mr-[3px] overflow-hidden rounded-[3px] text-left text-[11px] leading-[14px] font-medium ${named ? "px-2 py-1" : ""} ${on ? "shadow-[inset_0_0_0_2px_var(--ink)]" : ""} ${level > 2 ? "text-on-acc" : "text-ink"}`}
                          style={{ backgroundColor: `var(--h${level})` }}
                        >
                          {named ? name : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {tip.card}
        </div>
      </div>
    </Panel>
  );
}
