"use client";

import { useMemo, type ReactNode } from "react";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { formatNumber } from "@/lib/gsc/core";
import type { IndexStatus, IndexationPage } from "@/lib/gsc/types";
import { MARK, Panel, moveBetweenMarks, num, pathOf, useTip, useWidth } from "../kit";
import { treemap, type Tile } from "../treemap";

/**
 * Indexation's charts: one bar for every page found, a treemap of Google's reasons for the pages not
 * known to be indexed, and a board with a column for each status.
 */

export const STATUS_LABELS: Record<IndexStatus, string> = {
  indexed: "Indexed",
  "crawled-not-indexed": "Crawled – not indexed",
  "discovered-not-indexed": "Discovered – not indexed",
  excluded: "Excluded",
  error: "Error",
  unknown: "Not yet inspected",
};

export const STATUS_TONE: Record<IndexStatus, StatusTone> = {
  indexed: "ok",
  "crawled-not-indexed": "mid",
  "discovered-not-indexed": "mid",
  excluded: "bad",
  error: "bad",
  unknown: "off",
};

export const STATUS_ORDER: IndexStatus[] = ["indexed", "crawled-not-indexed", "discovered-not-indexed", "excluded", "error", "unknown"];

/** What each status means, for the inspector. */
export const STATUS_MEANING: Record<IndexStatus, string> = {
  indexed: "Google can show this page in its results.",
  "crawled-not-indexed": "Google has read this page and chose not to index it.",
  "discovered-not-indexed": "Google knows this page exists, but hasn't read it yet.",
  excluded: "Something keeps this page out of Google's index, such as a redirect, a noindex tag or another page Google prefers.",
  error: "Google couldn't read this page.",
  unknown: "Google hasn't been asked about this page yet. Inspect it to find out.",
};

export interface Reason {
  key: string;
  status: IndexStatus;
  /** Google's own words for it when it gave any. */
  label: string;
  pages: IndexationPage[];
}

export const reasonKey = (page: IndexationPage): string => `${page.status}|${page.coverageState ?? ""}`;

/** The pages grouped by status and by the reason Google gave, biggest group first. */
export function reasonsOf(pages: readonly IndexationPage[]): Reason[] {
  const out = new Map<string, Reason>();
  for (const page of pages) {
    const key = reasonKey(page);
    const found = out.get(key);
    if (found) found.pages.push(page);
    else {
      const label = page.coverageState || (page.status === "unknown" ? "Waiting for an inspection" : page.status === "indexed" ? "Has impressions" : "No reason given");
      out.set(key, { key, status: page.status, label, pages: [page] });
    }
  }
  return [...out.values()].sort((a, b) => b.pages.length - a.pages.length);
}

/** A tile's fill: its status colour, light enough for text to stay readable on it. */
const FILL: Record<StatusTone, string> = {
  ok: "color-mix(in srgb, var(--ok) 18%, var(--panel))",
  mid: "color-mix(in srgb, var(--mid) 22%, var(--panel))",
  bad: "color-mix(in srgb, var(--bad) 20%, var(--panel))",
  off: "var(--sunk)",
};

const pagesWord = (n: number): string => `${formatNumber(n)} ${n === 1 ? "page" : "pages"}`;

/** A, B, … Z, AA: letters run from the biggest reason to the smallest, the same in both treemaps. */
function letters(reasons: readonly Reason[]): Map<string, string> {
  return new Map(reasons.map((r, n) => [r.key, n < 26 ? String.fromCharCode(65 + n) : `${String.fromCharCode(64 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`]));
}

/** One treemap inside another, so the reasons of one status stay together. */
function tilesOf(reasons: readonly Reason[], width: number, height: number): Tile<Reason>[] {
  const groups = STATUS_ORDER.map((status) => ({ status, mine: reasons.filter((r) => r.status === status) }))
    .map((g) => ({ ...g, total: g.mine.reduce((sum, r) => sum + r.pages.length, 0) }))
    .filter((g) => g.total > 0)
    .sort((a, b) => b.total - a.total);
  return treemap(groups, (g) => g.total, width, height).flatMap((g) =>
    treemap(g.item.mine, (r) => r.pages.length, g.w, g.h).map((t) => ({ ...t, x: t.x + g.x, y: t.y + g.y })),
  );
}

/** Every page found in one bar, with the part that isn't known to be indexed opened out below it. */
export function StatusBar({ pages }: { pages: readonly IndexationPage[] }) {
  const n = (status: IndexStatus) => pages.filter((page) => page.status === status).length;
  const indexed = n("indexed");
  const waiting = n("unknown");
  const missing = pages.length - indexed - waiting;
  const edge = pages.length ? (100 * indexed) / pages.length : 0;
  return (
    <>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-ink2">
        {STATUS_ORDER.filter((status) => n(status) > 0).map((status) => (
          <StatusMark key={status} tone={STATUS_TONE[status]}>
            {STATUS_LABELS[status]} {formatNumber(n(status))}
          </StatusMark>
        ))}
      </div>
      <div>
        <div role="img" aria-label={`${pagesWord(indexed)} indexed, ${formatNumber(missing)} not indexed, ${formatNumber(waiting)} not yet inspected`} className="flex h-3.5 gap-0.5 overflow-hidden rounded">
          {indexed > 0 && <span title={`Indexed: ${formatNumber(indexed)}`} style={{ flex: `${indexed} 1 0`, backgroundColor: "var(--ok)" }} />}
          {missing > 0 && <span title={`Not indexed: ${formatNumber(missing)}`} style={{ flex: `${missing} 1 0`, backgroundColor: "var(--bad)" }} />}
          {waiting > 0 && <span title={`Not yet inspected: ${formatNumber(waiting)}`} className="rounded-r border border-dashed border-ink3" style={{ flex: `${waiting} 1 0` }} />}
        </div>
        {indexed < pages.length && (
          <svg aria-hidden viewBox="0 0 100 14" preserveAspectRatio="none" className="block h-3.5 w-full">
            <path d={`M${edge} 0L100 0L100 14L0 14Z`} fill="var(--raise)" opacity={0.6} />
            <path d={`M${edge} 1L0 14M100 1L100 14`} stroke="var(--line2)" fill="none" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </div>
    </>
  );
}

function useReasonTip() {
  const tip = useTip();
  const on = (reason: Reason) => tip.on({ title: reason.label, rows: [["Pages", formatNumber(reason.pages.length)]], note: STATUS_LABELS[reason.status] });
  return { ...tip, on };
}

/** The small treemap in the report, with its letters spelled out beside it. */
export function ReasonsSmall({ reasons, picked, onPick }: { reasons: Reason[]; picked: string | null; onPick: (reason: Reason) => void }) {
  const tip = useReasonTip();
  const [ref, width] = useWidth();
  const marks = useMemo(() => letters(reasons), [reasons]);
  const height = Math.max(150, Math.min(260, reasons.length * 20));
  const tiles = useMemo(() => tilesOf(reasons, width, height), [reasons, width, height]);
  if (!reasons.length) return <p className="py-4 text-center text-xs text-ink2">Every page found is indexed.</p>;

  return (
    <div ref={tip.box} className="relative grid grid-cols-[minmax(120px,0.62fr)_minmax(0,1fr)] gap-2.5 rounded-md border border-line2 p-1.5">
      {/* The list beside it has the same choices, so keyboards and screen readers use that. */}
      <div ref={ref} aria-hidden className="relative" style={{ height }}>
        {tiles.map((t) => (
          <button
            key={t.item.key}
            type="button"
            tabIndex={-1}
            onClick={() => onPick(t.item)}
            onPointerEnter={tip.on(t.item).onPointerEnter}
            onPointerLeave={tip.hide}
            className="absolute flex cursor-pointer items-center justify-center overflow-hidden border border-panel text-[11px] font-medium text-ink"
            style={{ left: t.x, top: t.y, width: t.w, height: t.h, backgroundColor: FILL[STATUS_TONE[t.item.status]], boxShadow: t.item.key === picked ? "inset 0 0 0 2px var(--ink)" : undefined }}
          >
            {t.w > 14 && t.h > 12 ? marks.get(t.item.key) : ""}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Google's reasons" className="flex max-h-[260px] min-w-0 flex-col overflow-y-auto">
        {reasons.map((r) => {
          const on = r.key === picked;
          return (
            <button
              key={r.key}
              type="button"
              aria-pressed={on}
              aria-label={`${STATUS_LABELS[r.status]}: ${r.label}, ${pagesWord(r.pages.length)}`}
              onClick={() => onPick(r)}
              className={`${MARK} grid min-h-5 shrink-0 grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-1.5 rounded-[3px] px-1 py-0.5 text-left text-[11px] leading-4 text-ink focus-visible:-outline-offset-2 ${on ? "bg-tint font-medium" : "hover:bg-raise"}`}
            >
              <span className="font-medium">{marks.get(r.key)}</span>
              <span className="[overflow-wrap:anywhere]">{r.label}</span>
              <span className="text-ink2">{formatNumber(r.pages.length)}</span>
            </button>
          );
        })}
      </div>
      {tip.card}
    </div>
  );
}

/** The Reasons view: the same treemap, big enough to hold the words. */
export function ReasonsMap({ pages, reasons, picked, onPick }: { pages: readonly IndexationPage[]; reasons: Reason[]; picked: string | null; onPick: (reason: Reason) => void }) {
  const tip = useReasonTip();
  const [ref, width] = useWidth();
  const marks = useMemo(() => letters(reasons), [reasons]);
  const height = 360;
  const drawn = useMemo(
    () =>
      tilesOf(reasons, width, height).map((t) => {
        const lines = Math.ceil((t.item.label.length * 6.6) / Math.max(1, t.w - 26));
        return { ...t, roomy: t.w > 92 && t.h > lines * 17 + 40 };
      }),
    [reasons, width],
  );
  const total = reasons.reduce((sum, r) => sum + r.pages.length, 0);
  const first = drawn.find((t) => t.item.key === picked)?.item.key ?? drawn[0]?.item.key;

  return (
    <Panel title={total === 1 ? "1 page isn't known to be in Google's index" : `${formatNumber(total)} pages aren't known to be in Google's index`}>
      <div className="flex flex-col gap-2 px-4 py-3">
        <StatusBar pages={pages} />
        {drawn.length === 0 && reasons.length === 0 ? <p className="py-6 text-center text-xs text-ink2">Every page found is indexed.</p> : null}
        <div ref={tip.box} className={`relative -mt-2 ${reasons.length ? "" : "hidden"}`}>
          <div
            ref={ref}
            role="group"
            aria-label="Google's reasons, by how many pages each one covers. Use the arrow keys to move between them."
            onKeyDown={moveBetweenMarks}
            className="relative overflow-hidden rounded-lg border border-line2"
            style={{ height }}
          >
            {drawn.map((t) => {
              const on = t.item.key === picked;
              return (
                <button
                  key={t.item.key}
                  type="button"
                  data-mark
                  tabIndex={t.item.key === first ? 0 : -1}
                  aria-pressed={on}
                  aria-label={`${STATUS_LABELS[t.item.status]}: ${t.item.label}, ${pagesWord(t.item.pages.length)}`}
                  onClick={() => onPick(t.item)}
                  {...tip.on(t.item)}
                  className={`${MARK} absolute flex flex-col gap-0.5 overflow-hidden border border-panel text-xs text-ink focus-visible:-outline-offset-4 ${t.roomy ? "items-start px-2.5 py-1.5 text-left" : "items-center justify-center leading-none"}`}
                  style={{ left: t.x, top: t.y, width: t.w, height: t.h, backgroundColor: FILL[STATUS_TONE[t.item.status]], boxShadow: on ? "inset 0 0 0 2px var(--ink)" : undefined }}
                >
                  <span className={t.roomy ? "text-[20px] font-bold leading-[26px]" : "font-medium"}>{t.roomy ? formatNumber(t.item.pages.length) : marks.get(t.item.key)}</span>
                  {t.roomy && <span className="[overflow-wrap:anywhere]">{t.item.label}</span>}
                </button>
              );
            })}
          </div>
          {tip.card}
        </div>
        {drawn.some((t) => !t.roomy) && (
          <div role="group" aria-label="Smaller reasons" className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink2">
            <span>Smaller tiles</span>
            {drawn
              .filter((t) => !t.roomy)
              .map((t) => (
                <button key={t.item.key} type="button" aria-pressed={t.item.key === picked} onClick={() => onPick(t.item)} className="rn-chip h-auto min-h-7 max-w-full whitespace-normal py-1 text-left">
                  <b className="font-medium text-ink">{marks.get(t.item.key)}</b>
                  {t.item.label}
                  <span>{formatNumber(t.item.pages.length)}</span>
                </button>
              ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

/** How many cards a lane shows. The rest are one button away, in the table. */
const PER_LANE = 40;

/** The Board view: one 320 px column for each status, scrolling sideways together. */
export function StatusBoard({
  pages,
  picked,
  filter,
  onPick,
  onFilter,
}: {
  pages: readonly IndexationPage[];
  picked: string | null;
  filter: IndexStatus | "all";
  onPick: (url: string) => void;
  onFilter: (status: IndexStatus | "all") => void;
}) {
  const lanes: IndexStatus[] = ["unknown", "crawled-not-indexed", "discovered-not-indexed", "excluded", "error", "indexed"];
  const card = (page: IndexationPage): ReactNode => {
    const reason = page.coverageState || (page.status === "unknown" ? "Waiting for an inspection" : page.status === "indexed" ? "Has impressions" : "No reason given");
    return (
      <>
        <span className="[overflow-wrap:anywhere]">{pathOf(page.url)}</span>
        <span className="text-[11px] text-ink2">
          {reason}
          {num(page.impressions) > 0 ? `, ${formatNumber(num(page.impressions))} impressions` : ""}
        </span>
      </>
    );
  };
  return (
    <div role="group" aria-label="Pages by status" className="flex gap-3 overflow-x-auto pb-1.5" style={{ height: "max(300px, calc(var(--page-h) - 280px))" }}>
      {lanes.map((status) => {
        const mine = pages.filter((page) => page.status === status);
        if (!mine.length) return null;
        const on = filter === status;
        return (
          <section key={status} aria-label={STATUS_LABELS[status]} className={`flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border bg-panel ${on ? "border-acc" : "border-line"}`}>
            <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs">
              <h2 className="font-bold text-ink">
                <StatusMark tone={STATUS_TONE[status]}>{STATUS_LABELS[status]}</StatusMark>
              </h2>
              <span className="text-ink2">{formatNumber(mine.length)}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {mine.slice(0, PER_LANE).map((page) => (
                <button
                  key={page.url}
                  type="button"
                  aria-pressed={page.url === picked}
                  onClick={() => onPick(page.url)}
                  className={`flex w-full cursor-pointer flex-col gap-0.5 border-b border-line px-3 py-2 text-left text-xs text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${page.url === picked ? "bg-tint" : "hover:bg-raise"}`}
                >
                  {card(page)}
                </button>
              ))}
            </div>
            <div className="border-t border-line p-1.5">
              <button type="button" aria-pressed={on} onClick={() => onFilter(on ? "all" : status)} className="rn-btn rn-btn-quiet rn-btn-sm w-full">
                {on ? "Show every status in the table" : `Show all ${formatNumber(mine.length)} in the table`}
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
