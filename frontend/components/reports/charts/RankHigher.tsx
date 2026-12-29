"use client";

import { useMemo, type PointerEvent } from "react";
import { formatNumber } from "@/lib/gsc/core";
import type { RankHigherItem } from "@/lib/gsc/types";
import { MARK, Meter, Panel, niceStep, useTip, useWidth } from "../kit";

/** Rank Higher's two charts: position against impressions, and a board of Google's result pages. */

export type ResultPage = 2 | 3 | 4;
export const RESULT_PAGES: { page: ResultPage; label: string; range: string }[] = [
  { page: 2, label: "Page 2", range: "Positions 11 to 20" },
  { page: 3, label: "Page 3", range: "Positions 21 to 30" },
  { page: 4, label: "Page 4 and beyond", range: "Position 31 and below" },
];
/** The results page an average position falls on. */
export const resultPageOf = (item: { position: number }): ResultPage => (item.position <= 20 ? 2 : item.position <= 30 ? 3 : 4);

const PLOT_H = 210;
const LEFT = 10;
/** How far above or below its dot a name may go when nothing nearer is free. */
const AWAY = [24, -36, 34, -46, 44, -56, 54, 64, -66, 76, 88];

interface Label {
  x: number;
  y: number;
  /** Where a thin line back to the dot starts, when the name had to move away from it. */
  from?: { x: number; y: number };
}

export function RankScatter({
  items,
  page,
  picked,
  onPick,
}: {
  /** Every keyword. `page` only highlights a results page. */
  items: RankHigherItem[];
  page: ResultPage | 0;
  picked: string | null;
  onPick: (keyword: string) => void;
}) {
  const tip = useTip();
  const [ref, width] = useWidth();

  // The ten biggest searches are named. A keyword picked in the table joins them.
  const sorted = useMemo(() => [...items].sort((a, b) => b.impressions - a.impressions), [items]);
  const ten = sorted.slice(0, 10);
  const extra = sorted.find((item) => item.keyword === picked && !ten.includes(item));
  const named = extra ? [...ten, extra] : ten;

  // Across: position on a log scale. Up: impressions on a cube-root scale, so rare searches get room too.
  const far = Math.max(60, Math.ceil(Math.max(LEFT, ...items.map((item) => item.position)) / 10) * 10);
  const top = niceStep(Math.max(1, sorted[0]?.impressions ?? 1), 1);
  const share = (position: number) => Math.log(Math.max(LEFT, Math.min(far, position)) / LEFT) / Math.log(far / LEFT);
  const x = (position: number) => share(position) * width;
  const y = (impressions: number) => (1 - Math.cbrt(Math.max(0, impressions) / top)) * PLOT_H;

  const cloud = useMemo(() => {
    const at = (position: number) => (Math.log(Math.max(LEFT, Math.min(far, position)) / LEFT) / Math.log(far / LEFT)) * width;
    return sorted
      .slice(10)
      .map((item) => `M${at(item.position).toFixed(1)} ${((1 - Math.cbrt(item.impressions / top)) * PLOT_H).toFixed(1)}h0.01`)
      .join("");
  }, [sorted, far, top, width]);

  /** Puts each name where it's clear of every named dot and of the names already placed. */
  const labels = new Map<string, Label>();
  const taken = named.map((item) => ({ x: x(item.position) - 8, y: y(item.impressions) - 8, w: 16, h: 16 }));
  for (const item of named) {
    const cx = x(item.position);
    const cy = y(item.impressions);
    const r = dotSize(item) / 2 + 4;
    const w = item.keyword.length * 6.2 + 4;
    const spots: [number, number][] = [
      [r, -7], [r, -18], [r, 4], [-r - w, -7], [-r - w, -18], [-r - w, 4], [-w / 2, -r - 14], [-w / 2, r],
      [-w * 0.8, -r - 14], [-w * 0.2, -r - 14], [-w * 0.8, r], [-w * 0.2, r], [r + 8, -28], [r + 8, 14], [-w / 2, -r - 27], [-w / 2, r + 13],
    ];
    const clear = ([dx, dy]: [number, number]) => {
      const bx = cx + dx;
      const by = cy + dy;
      return bx > 0 && bx + w < width && by > -2 && by + 14 < PLOT_H && !taken.some((t) => bx < t.x + t.w && bx + w > t.x && by < t.y + t.h && by + 14 > t.y);
    };
    let spot = spots.find(clear);
    let away = false;
    if (!spot) {
      // Nothing free beside it: the nearest free place above or below, joined to its dot by a line.
      spot = AWAY.flatMap((dy) => [-0.5, -0.2, -0.8, 0, -1].map((part): [number, number] => [part * w, dy])).find(clear);
      away = !!spot;
    }
    if (!spot) continue;
    const lx = cx + spot[0];
    const ly = cy + spot[1];
    labels.set(item.keyword, { x: lx, y: ly, from: away ? { x: Math.max(lx + 4, Math.min(lx + w - 4, cx)), y: spot[1] > 0 ? ly + 1 : ly + 13 } : undefined });
    taken.push({ x: cx + spot[0], y: cy + spot[1], w, h: 14 });
  }

  const info = (item: RankHigherItem) => ({
    title: item.keyword,
    about: { query: item.keyword, page: item.page },
    rows: [
      ["Position", `#${item.position.toFixed(1)}`],
      ["Impressions", formatNumber(item.impressions)],
      ["Clicks", formatNumber(item.clicks)],
    ] as [string, string][],
  });

  /** The keyword nearest the pointer, within 12 px. */
  const nearest = (e: PointerEvent<HTMLElement>): { item: RankHigherItem; left: number; top: number } | null => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    let best: RankHigherItem | null = null;
    let least = 12 * 12;
    for (const item of sorted) {
      const d = (x(item.position) - px) ** 2 + (y(item.impressions) - py) ** 2;
      if (d < least) {
        least = d;
        best = item;
      }
    }
    return best ? { item: best, left: r.left + x(best.position), top: r.top + y(best.impressions) } : null;
  };

  const counts = RESULT_PAGES.map((p) => items.filter((item) => resultPageOf(item) === p.page).length);
  const edges = [LEFT, 20, 30, far];
  const ticksX = [10, 15, 20, 30, 40, 60, 80, 100].filter((n) => n <= far);
  const ticksY = [1, 0.4, 0.12, 0.02, 0].map((n) => Math.round(n * top));

  return (
    <Panel
      label="Position against impressions"
      title="High and to the left: many people search it, and page 1 is close"
      subtitle={`The ${ten.length} biggest searches are named${extra ? ", and your pick" : ""}. ${
        sorted.length > named.length ? `Small dots are the other ${formatNumber(sorted.length - named.length)}. ` : ""
      }Both scales are stretched at the low end. Bubble size shows clicks.`}
    >
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto pb-1.5 pl-3 pr-4 pt-2">
          <div className="grid min-w-[600px] grid-cols-[46px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[11px] text-ink3">
            <span />
            <div className="relative h-4">
              {RESULT_PAGES.map((p, i) => (
                <span
                  key={p.page}
                  className={`absolute whitespace-nowrap pl-1 ${p.page === (page || 2) ? "font-medium text-acc-ink" : "text-ink2"}`}
                  style={{ left: `${100 * share(edges[i])}%` }}
                >
                  {p.label}: {formatNumber(counts[i])}
                </span>
              ))}
            </div>
            <div aria-hidden className="relative" style={{ height: PLOT_H }}>
              {ticksY.map((v) => (
                <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: y(v) }}>
                  {formatNumber(v)}
                </span>
              ))}
            </div>
            <div
              ref={ref}
              role="group"
              aria-label={`${formatNumber(items.length)} keywords by position and impressions. The ${ten.length} biggest searches are buttons, and every keyword is in the table below.`}
              className="relative cursor-crosshair border-b border-l border-line2"
              style={{ height: PLOT_H }}
              onPointerMove={(e) => {
                const hit = nearest(e);
                if (hit) tip.showAt(hit.left, hit.top - 5, hit.top + 5, info(hit.item));
                else tip.hide();
              }}
              onPointerLeave={tip.hide}
              onClick={(e) => {
                if ((e.target as Element).closest("button")) return;
                const hit = nearest(e as unknown as PointerEvent<HTMLElement>);
                if (hit) onPick(hit.item.keyword);
              }}
            >
              {RESULT_PAGES.map((p, i) => (
                <span
                  key={p.page}
                  aria-hidden
                  className={`absolute inset-y-0 ${i < 2 ? "border-r border-dashed border-line2" : ""} ${p.page === (page || 2) ? "bg-tint" : ""}`}
                  style={{ left: `${100 * share(edges[i])}%`, width: `${100 * (share(edges[i + 1]) - share(edges[i]))}%` }}
                />
              ))}
              {ticksY.map((v) => (
                <span key={v} aria-hidden className="absolute inset-x-0 h-px bg-line" style={{ top: y(v) }} />
              ))}
              {width > 0 && (
                <>
                  <svg aria-hidden width={width} height={PLOT_H} className="pointer-events-none absolute inset-0 overflow-visible">
                    <path d={cloud} fill="none" stroke="var(--s1)" strokeWidth={3} strokeLinecap="round" opacity={0.6} />
                    {named.map((item) => {
                      const from = labels.get(item.keyword)?.from;
                      return from ? <path key={item.keyword} d={`M${from.x} ${from.y}L${x(item.position)} ${y(item.impressions)}`} stroke="var(--ink3)" strokeWidth={1} /> : null;
                    })}
                  </svg>
                  {named.map((item) => {
                    const on = item.keyword === picked;
                    const size = dotSize(item);
                    return (
                      <button
                        key={item.keyword}
                        type="button"
                        aria-pressed={on}
                        aria-label={`${item.keyword}, position ${item.position.toFixed(1)}, ${formatNumber(item.impressions)} impressions, ${formatNumber(item.clicks)} clicks`}
                        onClick={() => onPick(item.keyword)}
                        onFocus={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          tip.showAt(r.left + r.width / 2, r.top, r.bottom, info(item));
                        }}
                        onBlur={tip.hide}
                        className={`${MARK} absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2`}
                        style={{
                          left: x(item.position),
                          top: y(item.impressions),
                          width: size,
                          height: size,
                          backgroundColor: on ? "var(--acc)" : "var(--s1)",
                          borderColor: on ? "var(--ink)" : "var(--panel)",
                        }}
                      />
                    );
                  })}
                  {named.map((item) => {
                    const at = labels.get(item.keyword);
                    return at ? (
                      <span
                        key={item.keyword}
                        aria-hidden
                        className={`pointer-events-none absolute whitespace-nowrap leading-[14px] text-ink ${item.keyword === picked ? "font-medium" : ""}`}
                        style={{ left: at.x, top: at.y }}
                      >
                        {item.keyword}
                      </span>
                    ) : null;
                  })}
                </>
              )}
            </div>
            <span />
            <div aria-hidden className="relative h-4">
              {ticksX.map((v) => (
                <span key={v} className="absolute -translate-x-1/2" style={{ left: `${100 * share(v)}%` }}>
                  #{v}
                </span>
              ))}
            </div>
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

const dotSize = (item: RankHigherItem): number => Math.min(28, 8 + Math.sqrt(item.clicks) * 0.7);

/* ------------------------------------------------------------------ board */

/** How many cards a lane shows. The rest are one button away, in the table. */
const PER_LANE = 30;

export function RankBoard({
  items,
  page,
  onPage,
  picked,
  onPick,
}: {
  items: RankHigherItem[];
  page: ResultPage | 0;
  onPage: (page: ResultPage | 0) => void;
  picked: string | null;
  onPick: (keyword: string) => void;
}) {
  const lanes = useMemo(
    () =>
      RESULT_PAGES.map((p) => {
        const mine = items.filter((item) => resultPageOf(item) === p.page).sort((a, b) => b.impressions - a.impressions);
        return { ...p, mine, impressions: mine.reduce((sum, item) => sum + item.impressions, 0) };
      }),
    [items],
  );
  const most = Math.max(1, ...items.map((item) => item.impressions));

  return (
    <div role="group" aria-label="Keywords by results page" className="flex gap-3 overflow-x-auto pb-1.5" style={{ height: "max(300px, calc(var(--page-h) - 300px))" }}>
      {lanes.map((lane) => (
        <section key={lane.page} aria-label={lane.label} className={`flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border bg-panel ${page === lane.page ? "border-acc" : "border-line"}`}>
          <div className="border-b border-line px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold text-ink">{lane.label}</h2>
              <span className="text-ink2">{formatNumber(lane.mine.length)}</span>
            </div>
            <p className="text-[11px] leading-4 text-ink2">
              {lane.range}, {formatNumber(lane.impressions)} impressions
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {lane.mine.slice(0, PER_LANE).map((item) => {
              const on = item.keyword === picked;
              return (
                <button
                  key={item.keyword}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onPick(item.keyword)}
                  className={`flex w-full cursor-pointer flex-col gap-1.5 border-b border-line px-3 py-2 text-left text-xs text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-raise"}`}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{item.keyword}</span>
                    <span className="shrink-0 text-ink2">#{item.position.toFixed(1)}</span>
                  </span>
                  <Meter share={item.impressions / most} />
                  <span className="flex justify-between gap-2 text-[11px] text-ink2">
                    <span>{formatNumber(item.impressions)} impressions</span>
                    <span>{(item.position - 10).toFixed(1)} to page 1</span>
                  </span>
                </button>
              );
            })}
            {lane.mine.length === 0 && <p className="px-3 py-6 text-center text-xs text-ink2">No keywords here.</p>}
          </div>
          <div className="border-t border-line p-1.5">
            <button type="button" aria-pressed={page === lane.page} onClick={() => onPage(page === lane.page ? 0 : lane.page)} className="rn-btn rn-btn-quiet rn-btn-sm w-full">
              {page === lane.page ? "Show every page in the table" : `Show all ${formatNumber(lane.mine.length)} in the table`}
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
