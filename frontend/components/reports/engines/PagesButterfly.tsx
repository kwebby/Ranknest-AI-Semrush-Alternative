"use client";

import { useId } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { formatNumber } from "@/lib/gsc/core";
import { ENGINE_COLOR } from "@/lib/search/engine";
import { Key, MARK, moveBetweenMarks, useTip, type TipRow } from "../kit";
import { fmtPct, pathOf, type PageCompare } from "./compute";

/**
 * Pages compared: each page's clicks either side of a middle line, Google to the left and Bing to the
 * right, on one scale ("clicks"); or how far each page's Bing share sits from the site's own ("lean"):
 * to the right when Bing sends it more of its clicks than it does for the site, to the left when Google
 * does. Every bar has its number written beside it, and each row says the same in words for screen readers.
 */

export type ButterflyMode = "clicks" | "lean";

const signedPts = (n: number): string => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)} pts`;

export function PagesButterfly({
  rows,
  mode,
  siteShare,
  picked,
  onPick,
}: {
  rows: readonly PageCompare[];
  mode: ButterflyMode;
  /** The site's Bing share of clicks, in percent: the middle line in "lean". */
  siteShare: number | null;
  picked: string | null;
  onPick: (key: string) => void;
}) {
  const tip = useTip();
  const summaryId = useId();
  const lean = mode === "lean";
  const shown = lean ? rows.filter((r) => r.lean !== null) : rows;
  if (!shown.length) return <p className="py-6 text-center text-xs text-ink3">{lean ? "No page has clicks from both engines." : "No pages to compare."}</p>;

  const most = lean ? Math.max(0.1, ...shown.map((r) => Math.abs(r.lean ?? 0))) : Math.max(1, ...shown.flatMap((r) => [r.googleClicks, r.bingClicks]));
  const width = (v: number) => `${Math.max(0, Math.min(1, Math.abs(v) / most)) * 72}%`;
  const active = Math.max(0, shown.findIndex((r) => r.key === picked));

  const rowsFor = (r: PageCompare): TipRow[] => [
    { label: "Google", value: `${formatNumber(r.googleClicks)} clicks`, color: ENGINE_COLOR.google, icon: <BrandIcon name="google" size={12} showTitle={false} /> },
    { label: "Bing", value: `${formatNumber(r.bingClicks)} clicks`, color: ENGINE_COLOR.bing, icon: <BrandIcon name="bing" size={12} showTitle={false} /> },
    ["Bing's share", r.bingShare === null ? "—" : fmtPct(r.bingShare)],
    ...(r.lean !== null ? ([["Against the site", signedPts(r.lean)]] as TipRow[]) : []),
  ];
  const said = (r: PageCompare) =>
    `${pathOf(r.page)}: Google ${formatNumber(r.googleClicks)} clicks, Bing ${formatNumber(r.bingClicks)} clicks` +
    (r.bingShare !== null ? `, ${fmtPct(r.bingShare)} from Bing` : "") +
    (r.lean !== null ? `, ${signedPts(r.lean)} against the site` : "") +
    ".";
  const summary = lean
    ? `${shown.length} pages, each one's Bing share of clicks against the site's ${siteShare === null ? "" : fmtPct(siteShare)}: to the right when Bing sends it more, to the left when Google does.`
    : `${shown.length} pages, Google's clicks to the left of the middle line and Bing's to the right, on one scale.`;

  return (
    <div ref={tip.box} data-chart="pages-butterfly" className="relative min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-ink2">
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          <Key color={ENGINE_COLOR.google} shape="square">
            <BrandIcon name="google" size={12} showTitle={false} /> {lean ? "Leans to Google" : "Google clicks"}
          </Key>
          <Key color={ENGINE_COLOR.bing} shape="square">
            <BrandIcon name="bing" size={12} showTitle={false} /> {lean ? "Leans to Bing" : "Bing clicks"}
          </Key>
        </span>
        {lean && siteShare !== null && <span>Middle line: the site&apos;s {fmtPct(siteShare)} from Bing</span>}
      </div>
      <ul role="list" aria-label={lean ? "Each page's Bing share against the site's" : "Clicks per page on Google and Bing"} aria-describedby={summaryId} onKeyDown={moveBetweenMarks} className="flex flex-col">
        {shown.map((r, i) => {
          const on = r.key === picked;
          const left = lean ? ((r.lean ?? 0) < 0 ? r.lean! : 0) : r.googleClicks;
          const right = lean ? ((r.lean ?? 0) > 0 ? r.lean! : 0) : r.bingClicks;
          const leftText = lean ? ((r.lean ?? 0) < 0 ? signedPts(r.lean!) : "") : formatNumber(r.googleClicks);
          const rightText = lean ? ((r.lean ?? 0) >= 0 ? signedPts(r.lean ?? 0) : "") : formatNumber(r.bingClicks);
          return (
            <li key={r.key}>
              <button
                type="button"
                data-mark
                tabIndex={i === active ? 0 : -1}
                aria-pressed={on}
                aria-label={said(r)}
                onClick={() => onPick(r.key)}
                {...tip.on({ title: pathOf(r.page), rows: rowsFor(r) })}
                className={`${MARK} grid h-7 w-full grid-cols-[minmax(0,40%)_minmax(0,1fr)_minmax(0,1fr)] items-center rounded-[5px] text-left text-xs text-ink ${on ? "bg-tint" : "hover:bg-raise"}`}
              >
                <span className="flex min-w-0 items-center gap-1.5 px-2">
                  <SiteIcon site={r.page} size={14} />
                  <span className="truncate" title={r.page}>
                    {pathOf(r.page)}
                  </span>
                </span>
                <span aria-hidden className="flex h-full min-w-0 items-center justify-end gap-1.5 border-r border-ink3 pr-0">
                  <span className="shrink-0 text-[11px] tabular-nums text-ink2">{leftText}</span>
                  {left !== 0 && <span className="h-3.5 shrink-0 rounded-l-sm" style={{ width: width(left), backgroundColor: ENGINE_COLOR.google }} />}
                </span>
                <span aria-hidden className="flex h-full min-w-0 items-center gap-1.5">
                  {right !== 0 && <span className="h-3.5 shrink-0 rounded-r-sm" style={{ width: width(right), backgroundColor: ENGINE_COLOR.bing }} />}
                  <span className="shrink-0 text-[11px] tabular-nums text-ink2">{rightText}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p id={summaryId} className="sr-only">
        {summary}
      </p>
      {tip.card}
    </div>
  );
}
