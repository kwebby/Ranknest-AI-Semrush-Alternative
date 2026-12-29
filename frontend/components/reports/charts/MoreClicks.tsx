"use client";

import { useMemo, useState } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Segmented } from "@/components/v2/Segmented";
import { expectedCtr, formatNumber } from "@/lib/gsc/core";
import type { KeywordOpportunity } from "@/lib/gsc/types";
import { Key, MARK, Meter, Panel, niceStep, useTip } from "../kit";

/** Get More Clicks' two charts: the gap between now and #5, and where the keywords sit on page 1. */

export const PLACES = [6, 7, 8, 9, 10] as const;
/** The place on the first page nearest a keyword's average position. */
export const placeOf = (item: { position: number }): number => Math.max(6, Math.min(10, Math.round(item.position)));

/** The click rate the report uses for #5 (lib/gsc/reports builds each Potential with it). */
export const TARGET_CTR = 100 * expectedCtr(5);

const rate = (item: KeywordOpportunity): number => (item.impressions ? (100 * item.currentClicks) / item.impressions : 0);

const GRID = "grid grid-cols-[minmax(130px,178px)_40px_minmax(120px,1fr)_104px_68px] items-center gap-2.5";

export function ClicksGap({
  items,
  place,
  picked,
  onPick,
  short,
}: {
  /** Already limited to one place when `place` is set. */
  items: KeywordOpportunity[];
  place: number;
  picked: string | null;
  onPick: (keyword: string) => void;
  short: boolean;
}) {
  const [mode, setMode] = useState<"clicks" | "ctr">("clicks");
  const tip = useTip();
  const isCtr = mode === "ctr";

  const best = useMemo(() => [...items].sort((a, b) => b.uplift - a.uplift), [items]);
  const top = best.slice(0, short ? 6 : 8);
  // A keyword picked in the table joins them, so both show the same one.
  const extra = best.find((item) => item.keyword === picked && !top.includes(item));
  const shown = extra ? [...top, extra] : top;

  const now = (item: KeywordOpportunity) => (isCtr ? rate(item) : item.currentClicks);
  const target = (item: KeywordOpportunity) => (isCtr ? TARGET_CTR : item.potentialClicks);
  const step = niceStep(Math.max(1, ...shown.flatMap((item) => [now(item), target(item)])), 4);
  const at = (v: number) => `${Math.min(100, (100 * v) / (4 * step))}%`;

  const sum = (key: "currentClicks" | "potentialClicks" | "uplift") => items.reduce((s, item) => s + item[key], 0);
  const row = short ? "h-[18px] text-[11px]" : "h-[26px] text-xs";

  return (
    <Panel
      label="The gap between now and number 5"
      title={
        isCtr
          ? `CTR now, against the usual ${TARGET_CTR.toFixed(1)}% at #5`
          : `${formatNumber(sum("currentClicks"))} clicks now, ${formatNumber(sum("potentialClicks"))} if all ${formatNumber(items.length)} reach #5 (+${formatNumber(sum("uplift"))})`
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-x-4">
          <Key color="var(--ref)" shape="ring">Now</Key>
          <Key color="var(--s1)" shape="dot">If it reaches #5</Key>
          <span>
            The {top.length} with the most to gain{place ? ` near #${place}` : ""}
            {extra ? ", and your pick" : ""}
          </span>
        </span>
      }
      actions={
        <Segmented
          label="Measure"
          size="sm"
          options={[
            { value: "clicks", label: "Clicks" },
            { value: "ctr", label: "CTR" },
          ]}
          value={mode}
          onChange={setMode}
        />
      }
    >
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto">
          <div role="group" aria-label={isCtr ? "CTR now and the usual CTR at number 5, for each keyword" : "Clicks now and at number 5, for each keyword"} className="min-w-[600px] px-2 pb-1.5 pt-0.5">
            {shown.map((item) => {
              const on = item.keyword === picked;
              const a = now(item);
              const b = target(item);
              return (
                <button
                  key={item.keyword}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${item.keyword}, at #${item.position.toFixed(1)}, ${formatNumber(item.currentClicks)} clicks now, ${formatNumber(item.potentialClicks)} at #5, CTR ${rate(item).toFixed(2)}% against the usual ${TARGET_CTR.toFixed(1)}%`}
                  onClick={() => onPick(item.keyword)}
                  {...tip.on({
                    title: item.keyword,
                    about: { query: item.keyword, page: item.page },
                    rows: [
                      ["Current", formatNumber(item.currentClicks)],
                      ["Potential at #5", formatNumber(item.potentialClicks)],
                      ["Uplift", `+${formatNumber(item.uplift)}`],
                      ["CTR now", `${rate(item).toFixed(2)}%`],
                      ["Position", `#${item.position.toFixed(1)}`],
                    ],
                  })}
                  className={`${MARK} ${GRID} ${row} w-full rounded-md px-2 text-left text-ink ${on ? "bg-tint" : "hover:bg-raise"}`}
                >
                  <span className="truncate">{item.keyword}</span>
                  <span className="text-[11px] text-ink2">#{item.position.toFixed(1)}</span>
                  <span className="relative h-full border-r border-line">
                    {[0, 25, 50, 75].map((x) => (
                      <span key={x} className="absolute inset-y-0 w-px bg-line" style={{ left: `${x}%` }} />
                    ))}
                    <span
                      className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-sm transition-[left,width] motion-reduce:transition-none"
                      style={{ left: at(Math.min(a, b)), width: `calc(${at(Math.max(a, b))} - ${at(Math.min(a, b))})`, backgroundColor: b >= a ? "var(--s1)" : "var(--ref)" }}
                    />
                    <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-s1 transition-[left] motion-reduce:transition-none" style={{ left: at(b) }} />
                    <span
                      className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] bg-panel transition-[left] motion-reduce:transition-none"
                      style={{ left: at(a), borderColor: "var(--ref)" }}
                    />
                  </span>
                  <span className="text-right text-ink2">
                    {isCtr ? `${a.toFixed(2)}% → ${b.toFixed(2)}%` : `${formatNumber(a)} → ${formatNumber(b)}`}
                  </span>
                  <span className="text-right font-medium">{isCtr ? `+${Math.max(0, b - a).toFixed(2)} pts` : `+${formatNumber(item.uplift)}`}</span>
                </button>
              );
            })}
            <div aria-hidden className={`${GRID} px-2 pt-0.5 text-[11px] text-ink3`}>
              <span />
              <span />
              <span className="relative h-4">
                {[0, 1, 2, 3, 4].map((n) => (
                  <span key={n} className="absolute -translate-x-1/2" style={{ left: `${n * 25}%` }}>
                    {isCtr ? `${Number((n * step).toFixed(2))}%` : formatNumber(n * step)}
                  </span>
                ))}
              </span>
              <span className="text-right">Now → at #5</span>
              <span className="text-right">Uplift</span>
            </div>
          </div>
        </div>
        {tip.card}
      </div>
    </Panel>
  );
}

/** Google's first page, with every keyword in the place nearest its average position. */
export function FirstPage({
  items,
  place,
  onPlace,
  picked,
  onPick,
}: {
  items: KeywordOpportunity[];
  place: number;
  onPlace: (place: number) => void;
  picked: string | null;
  onPick: (keyword: string) => void;
}) {
  const slots = useMemo(
    () =>
      PLACES.map((n) => {
        const mine = items.filter((item) => placeOf(item) === n).sort((a, b) => b.uplift - a.uplift);
        const sum = (key: "uplift" | "currentClicks" | "impressions") => mine.reduce((s, item) => s + item[key], 0);
        return { n, mine, uplift: sum("uplift"), clicks: sum("currentClicks"), impressions: sum("impressions") };
      }),
    [items],
  );
  const most = Math.max(1, ...slots.map((slot) => slot.uplift));

  return (
    <Panel
      label="Google's first page"
      title="Where your keywords sit on Google's first page"
      subtitle="Each keyword is in the place nearest its average position. The bar shows the clicks to gain."
    >
      <div className="flex flex-col gap-1.5 px-4 py-3.5 text-xs text-ink">
        <div className="flex items-center gap-1.5 pb-1.5 pl-10 font-medium">
          <BrandIcon name="google" size={18} showTitle={false} /> Google, page 1
        </div>
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="flex items-center gap-3">
            <span className="w-7 shrink-0 text-right text-ink2">#{n}</span>
            <span className="min-w-0 flex-1 rounded-md border border-dashed border-line2 px-3 py-1.5 text-[11px] text-ink2">Results above yours</span>
          </div>
        ))}
        <div className="flex items-center gap-3">
          <span className="w-7 shrink-0 text-right font-medium text-acc-ink">#5</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-acc bg-tint px-3 py-2">
            <span className="font-medium">The target for everything below</span>
            <span className="text-ink2">{TARGET_CTR.toFixed(1)}% of searchers usually click here</span>
          </div>
        </div>
        {slots.map((slot) => {
          const on = place === slot.n;
          return (
            <section key={slot.n} aria-label={`Position ${slot.n}`} className="flex items-start gap-3">
              <span className="w-7 shrink-0 pt-3 text-right font-medium">#{slot.n}</span>
              <div className={`flex min-w-0 flex-1 flex-col gap-2 rounded-lg border px-3.5 py-2.5 ${on ? "border-acc bg-tint" : "border-line bg-panel"}`}>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="font-medium">
                    {formatNumber(slot.mine.length)} {slot.mine.length === 1 ? "keyword" : "keywords"}
                  </span>
                  <span className="flex flex-wrap gap-x-4 text-ink2">
                    <span>{formatNumber(slot.impressions)} impressions</span>
                    <span>{formatNumber(slot.clicks)} clicks</span>
                    <span className="font-medium text-ink">+{formatNumber(slot.uplift)} to gain</span>
                  </span>
                </div>
                <Meter share={slot.uplift / most} />
                {slot.mine.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {slot.mine.slice(0, 3).map((item) => (
                      <button key={item.keyword} type="button" aria-pressed={item.keyword === picked} onClick={() => onPick(item.keyword)} className="rn-chip max-w-full">
                        <span className="truncate">{item.keyword}</span>
                        <span>+{formatNumber(item.uplift)}</span>
                      </button>
                    ))}
                    <button type="button" aria-pressed={on} onClick={() => onPlace(on ? 0 : slot.n)} className="rn-btn rn-btn-quiet rn-btn-sm">
                      {on ? "Show every place in the table" : `Show all ${formatNumber(slot.mine.length)} in the table`}
                    </button>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
