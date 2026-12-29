"use client";

import { useMemo, useState } from "react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Pick, pickedRow } from "@/components/airesponses/parts";
import { AreaChart } from "@/components/charts/Viz";
import { MARK, Meter, moveBetweenMarks, useTip } from "@/components/reports/kit";
import { useBox } from "@/components/prompts/useBox";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { compact } from "@/lib/geo/aivis-demo";
import type { BrandPerfCompetitor, BrandPerfHeatmapRow, BrandPerfReport, BrandPerfTrendPoint, SentimentSplit } from "@/lib/geo/types";
import { formatNumber } from "@/lib/reports/meta";
import { siteHost } from "@/lib/site-icons/host";
import { itemFor, leaderOf, plottable, type BrandPick } from "./model";
import { NAME_H, layoutScatter, valuesText } from "./scatter";

/**
 * Brand Performance's charts. Each has one scale, its numbers on hover and keyboard focus, and the same
 * numbers in a table or a list on the page. You are always green.
 *
 * Brand names can come from AI chat (it can start a report) or from the AI that reads the answers, so
 * their icons are always untrusted: the app shows one only if it already has it.
 */

interface PickProps {
  picked: BrandPick | null;
  onPick: (pick: BrandPick) => void;
}

/** A brand's name. Some brands are named by their website, which gets its icon. */
export function Brand({ name, you = false, className = "" }: { name: string; you?: boolean; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${className}`}>
      <SiteIcon site={name} size={14} untrusted />
      <span className="truncate" title={name}>
        {name}
      </span>
      {you && <span className="rn-tag shrink-0 font-normal">You</span>}
    </span>
  );
}

const isBrand = (pick: BrandPick | null, brand: string) => pick?.kind === "brand" && pick.brand === brand;

/* ---------------------------------------------------------------- scatter */

/** Share of Voice across, sentiment up, and a bubble for each brand. */
export function SovScatter({ report, picked, onPick, className = "h-[280px]" }: PickProps & { report: BrandPerfReport; className?: string }) {
  const points = useMemo(() => plottable(report), [report]);
  const { ref, size, measure } = useBox();
  const tip = useTip();
  const chart = useMemo(() => layoutScatter(points, size.w, size.h, measure, (brand) => !!siteHost(brand)), [points, size.w, size.h, measure]);
  const entry = (chart?.spots.find((s) => isBrand(picked, s.point.brand)) ?? chart?.spots[0])?.point.brand;

  return (
    <div
      ref={tip.box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape") tip.hide();
      }}
    >
      <div ref={ref} role="group" aria-label="Share of Voice across, sentiment up. Use the arrow keys to move between brands." onKeyDown={moveBetweenMarks} className={`relative overflow-hidden text-[11px] leading-4 text-ink3 ${className}`}>
        {chart && (
          <>
            <svg aria-hidden width={size.w} height={size.h} className="absolute inset-0">
              <rect x={chart.plot.x} y={chart.plot.y} width={chart.plot.w} height={chart.plot.h} rx={6} className="fill-none stroke-line" />
              <rect x={chart.leaders.x} y={chart.plot.y + 1} width={chart.plot.x + chart.plot.w - chart.leaders.x - 1} height={chart.leaders.bottom - chart.plot.y - 2} fill="var(--tint)" opacity={0.6} />
              {chart.yTicks.map((t) => (
                <line key={t.value} x1={chart.plot.x} x2={chart.plot.x + chart.plot.w} y1={t.at} y2={t.at} className="stroke-line" />
              ))}
            </svg>
            <span className="absolute font-medium text-acc-ink" style={{ left: chart.leaders.x + 8, top: chart.plot.y + 4 }}>
              Leaders
            </span>
            {chart.yTicks.map((t) => (
              <span key={t.value} aria-hidden className="absolute left-0 w-6 -translate-y-1/2 text-right" style={{ top: t.at }}>
                {t.value}
              </span>
            ))}
            {chart.xTicks.map((t) => (
              <span key={t.value} aria-hidden className="absolute bottom-0 -translate-x-1/2 whitespace-nowrap" style={{ left: t.at }}>
                {t.value}%
              </span>
            ))}
            {chart.spots.map(({ point, x, y, r }) => {
              const on = isBrand(picked, point.brand);
              return (
                <button
                  key={point.brand}
                  type="button"
                  data-mark
                  tabIndex={point.brand === entry ? 0 : -1}
                  aria-pressed={on}
                  aria-label={`${point.brand}${point.isYou ? " (you)" : ""}: ${valuesText(point)}, ${formatNumber(point.mentions)} mentions`}
                  onClick={() => onPick({ kind: "brand", brand: point.brand })}
                  {...tip.on({
                    title: point.isYou ? `${point.brand} (you)` : point.brand,
                    rows: [
                      ["Share of Voice", `${point.sov}%`],
                      ["Sentiment", String(point.sentiment)],
                      ["Mentions", formatNumber(point.mentions)],
                    ],
                  })}
                  className={`absolute rounded-full border-2 ${MARK}`}
                  style={{
                    left: x - r,
                    top: y - r,
                    width: 2 * r,
                    height: 2 * r,
                    background: point.isYou ? "var(--acc)" : "var(--s1)",
                    borderColor: on ? "var(--ink)" : "var(--panel)",
                  }}
                />
              );
            })}
            {chart.spots.map(
              ({ point, label }) =>
                label && (
                  <span key={point.brand} aria-hidden data-label className="pointer-events-none absolute whitespace-nowrap" style={{ left: label.x, top: label.y, width: label.w }}>
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-ink" style={{ height: NAME_H }}>
                      <SiteIcon site={point.brand} size={14} untrusted /> {point.brand}
                    </span>
                    {label.values && <span className="block text-ink2">{valuesText(point)}</span>}
                  </span>
                ),
            )}
          </>
        )}
      </div>
      {tip.card}
    </div>
  );
}

/** What the chart's parts mean. */
export function ScatterNote({ report }: { report: BrandPerfReport }) {
  const points = plottable(report);
  // The sizes don't matter for this: only where the axes start, and where leaders begin.
  const chart = layoutScatter(points, 600, 300, (text) => text.length * 6, () => false);
  if (!chart) return null;
  return (
    <>
      Bubble size = mentions · you = green{chart.low > 0 ? ` · the sentiment axis starts at ${chart.low}` : ""}. Leaders have {chart.leadersFrom}% share or more, and sentiment of 50 or more.
    </>
  );
}

/* ------------------------------------------------------------ share ring */

/** Up to five brands. The rest, and any share the report doesn't give to a brand, are one slice. */
export function shareSlices(competitors: readonly BrandPerfCompetitor[]): { label: string; brand: string | null; you: boolean; share: number }[] {
  const sorted = [...competitors].sort((a, b) => b.sov - a.sov);
  // Yours is always one of the five.
  const you = sorted.findIndex((c) => c.isYou);
  const shown = you > 4 ? [...sorted.slice(0, 4), sorted[you]] : sorted.slice(0, 5);
  const given = sorted.reduce((sum, c) => sum + c.sov, 0);
  const other = Math.round(10 * (Math.max(100, given) - shown.reduce((sum, c) => sum + c.sov, 0))) / 10;
  return [
    ...shown.map((c) => ({ label: c.brand, brand: c.brand, you: c.isYou, share: c.sov })),
    // Each share is rounded, so they can miss 100% by a little.
    ...(other >= 0.5 ? [{ label: sorted.length > shown.length ? `Other (${sorted.length - shown.length})` : "Other", brand: null, you: false, share: other }] : []),
  ];
}

export function ShareRing({ competitors, picked, onPick }: PickProps & { competitors: readonly BrandPerfCompetitor[] }) {
  const slices = shareSlices(competitors);
  const total = slices.reduce((sum, s) => sum + s.share, 0);
  const [over, setOver] = useState<string | null>(null);
  if (!total) return <p className="py-6 text-center text-xs text-ink2">No data</p>;
  const round = 2 * Math.PI * 16;
  // You're green. Everyone else is grey, darkest first.
  let rank = 0;
  let turned = 0;
  const drawn = slices.map((slice) => {
    const color = slice.you ? "var(--acc)" : slice.brand ? `color-mix(in oklab, var(--ref) ${100 - 17 * rank++}%, var(--panel))` : "var(--line2)";
    const length = (slice.share / total) * round;
    const start = turned;
    turned += length;
    return { ...slice, color, length, start };
  });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <svg viewBox="0 0 42 42" width={108} height={108} role="img" aria-label={slices.map((s) => `${s.label} ${s.share}%`).join(", ")} className="mx-auto shrink-0 -rotate-90">
        {drawn.map((s) => (
          <circle
            key={s.label}
            cx={21}
            cy={21}
            r={16}
            fill="none"
            stroke={s.color}
            strokeWidth={over === s.label ? 8.5 : 7}
            strokeDasharray={`${Math.max(0.3, s.length - (drawn.length > 1 ? 0.8 : 0))} ${round}`}
            strokeDashoffset={-s.start}
            onPointerEnter={() => setOver(s.label)}
            onPointerLeave={() => setOver(null)}
          >
            <title>{`${s.label}: ${s.share}%`}</title>
          </circle>
        ))}
      </svg>
      <ul className="min-w-0 flex-[1_1_150px]">
        {drawn.map((s) => {
          const row = (
            <>
              <span aria-hidden className="size-[9px] shrink-0 rounded-sm" style={{ backgroundColor: s.color }} />
              <span className="flex min-w-0 flex-1">{s.brand ? <Brand name={s.label} you={s.you} className={s.you ? "font-semibold" : ""} /> : s.label}</span>
              <span className="shrink-0 tabular-nums">{s.share}%</span>
            </>
          );
          const line = `flex min-h-7 w-full items-center gap-2 rounded px-1.5 ${over === s.label || (s.brand && isBrand(picked, s.brand)) ? "bg-tint" : ""}`;
          return (
            <li key={s.label} onPointerEnter={() => setOver(s.label)} onPointerLeave={() => setOver(null)}>
              {s.brand ? (
                <Pick on={isBrand(picked, s.brand)} onPick={() => onPick({ kind: "brand", brand: s.brand! })} className={line}>
                  {row}
                </Pick>
              ) : (
                <span className={`${line} text-ink2`}>{row}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* -------------------------------------------------------------- sentiment */

export function scoreBand(score: number): { word: string; tone: "ok" | "mid" | "bad" } {
  return score >= 66 ? { word: "Positive", tone: "ok" } : score >= 45 ? { word: "Mixed", tone: "mid" } : { word: "Negative", tone: "bad" };
}

/** A score from 0 to 100 on a scale with its three bands. */
export function ScoreScale({ score }: { score: number }) {
  const at = Math.max(0, Math.min(100, score));
  const band = scoreBand(score);
  const BANDS = [
    { share: 45, fill: "var(--h0)", text: "Negative, under 45" },
    { share: 21, fill: "var(--h1)", text: "Mixed" },
    { share: 34, fill: "var(--h2)", text: "Positive, 66 or more" },
  ];
  return (
    <div>
      <div role="img" aria-label={`A score of ${score} on a scale of 0 to 100. ${band.word}.`} className="relative pt-7">
        <span className="absolute top-0 -translate-x-1/2 text-[20px] leading-6 font-semibold text-ink" style={{ left: `${Math.max(6, Math.min(94, at))}%` }}>
          {score}
        </span>
        <span className="absolute top-6 h-6 w-0.5 -translate-x-1/2 bg-ink" style={{ left: `${at}%` }} />
        <div className="flex h-3.5 gap-0.5">
          {BANDS.map((b) => (
            <span key={b.text} title={b.text} className="first:rounded-l last:rounded-r" style={{ flex: `${b.share} 1 0`, background: b.fill }} />
          ))}
        </div>
      </div>
      <div className="mt-1.5 flex gap-0.5 text-[11px] leading-4 text-ink2">
        {BANDS.map((b) => (
          <span key={b.text} className="min-w-0" style={{ flex: `${b.share} 1 0` }}>
            {b.text}
          </span>
        ))}
      </div>
    </div>
  );
}

export function SplitBar({ split }: { split: SentimentSplit }) {
  const parts = [
    { key: "Positive", value: split.positive, tone: "ok", fill: "var(--ok)" },
    { key: "Neutral", value: split.neutral, tone: "off", fill: "var(--line2)" },
    { key: "Negative", value: split.negative, tone: "bad", fill: "var(--bad)" },
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <div role="img" aria-label={parts.map((p) => `${p.key} ${p.value}%`).join(", ")} className="flex h-3.5 gap-0.5 overflow-hidden rounded">
        {parts.map((p) => p.value > 0 && <span key={p.key} title={`${p.key} ${p.value}%`} style={{ flex: `${p.value} 1 0`, background: p.fill }} />)}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1">
        {parts.map((p) => (
          <StatusMark key={p.key} tone={p.tone}>
            {p.key} {p.value}%
          </StatusMark>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- over time */

const MONTH_SORT: SortColumns<BrandPerfTrendPoint> = {
  month: (t) => t.date,
  favorable: (t) => t.favorable,
  positive: (t) => t.positive,
  neutral: (t) => t.neutral,
  negative: (t) => t.negative,
};
const FIRST_MONTHS = 6;

/** Favorable sentiment by month, and the table it's drawn from: the newest months first. */
export function SentimentOverTime({ trend }: { trend: readonly BrandPerfTrendPoint[] }) {
  const newest = useMemo(() => [...trend].reverse(), [trend]);
  const sort = useTableSort(newest, MONTH_SORT);
  const [all, setAll] = useState(false);
  const points = useMemo(() => trend.map((t) => ({ date: t.date, favorable: t.favorable })), [trend]);
  const rows = all ? sort.rows : sort.rows.slice(0, FIRST_MONTHS);
  return (
    <>
      <div className="px-4 py-3">
        <AreaChart points={points} series={[{ key: "favorable", color: "var(--s1)", label: "Favorable %" }]} height={170} />
      </div>
      <div className="overflow-x-auto border-t border-line">
        <table className="rn-tbl">
          <thead>
            <tr>
              <SortableTh sort={sort} col="month">Month</SortableTh>
              <SortableTh sort={sort} col="favorable" align="right" className="px-1.5! text-right">Favorable</SortableTh>
              <SortableTh sort={sort} col="positive" align="right" className="px-1.5! text-right">Positive</SortableTh>
              <SortableTh sort={sort} col="neutral" align="right" className="px-1.5! text-right">Neutral</SortableTh>
              <SortableTh sort={sort} col="negative" align="right" className="pl-1.5! text-right">Negative</SortableTh>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.date}>
                <td className="h-[30px]! whitespace-nowrap">{t.date}</td>
                <td className="h-[30px]! px-1.5! text-right font-medium">{t.favorable}%</td>
                <td className="h-[30px]! px-1.5! text-right">{compact(t.positive)}</td>
                <td className="h-[30px]! px-1.5! text-right">{compact(t.neutral)}</td>
                <td className="h-[30px]! pl-1.5! text-right">{compact(t.negative)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {trend.length > FIRST_MONTHS && (
        <div className="border-t border-line px-2 py-1.5">
          <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className="rn-btn rn-btn-quiet rn-btn-sm">
            {all ? "Show fewer months" : `Show all ${trend.length} months`}
          </button>
        </div>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- heatmap */

const STEPS = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
const stepOf = (frequency: number): number => (frequency >= 70 ? 4 : frequency >= 55 ? 3 : frequency >= 40 ? 2 : frequency >= 20 ? 1 : 0);

export function HeatKey() {
  return (
    <span className="flex items-center gap-1.5 text-[11px] leading-4 text-ink2">
      Discussed less
      {STEPS.map((fill) => (
        <span key={fill} aria-hidden className="h-3 w-4 rounded-sm" style={{ backgroundColor: fill }} />
      ))}
      More
    </span>
  );
}

export function Heatmap({ report, picked, onPick }: PickProps & { report: BrandPerfReport }) {
  const data = report.heatmap;
  // One column per brand, so a click lists the drivers that brand is strongest on. Keys are
  // prefixed because a brand could be called "driver".
  const sortColumns = useMemo(() => {
    const out: SortColumns<BrandPerfHeatmapRow> = { driver: (r) => r.driver };
    for (const brand of data.brands) out[`b:${brand}`] = (r) => r.values.find((v) => v.brand === brand)?.frequency ?? null;
    return out;
  }, [data.brands]);
  const sort = useTableSort(data.rows, sortColumns);

  return (
    <div className="overflow-x-auto">
      <table className="rn-tbl" style={{ minWidth: 250 + 108 * data.brands.length }}>
        <thead>
          <tr>
            <SortableTh sort={sort} col="driver">
              Business driver
            </SortableTh>
            {data.brands.map((brand) => (
              <SortableTh key={brand} sort={sort} col={`b:${brand}`} align="center" className="px-1! text-center">
                {/* Room left for the sort chevron inside the column. */}
                <Brand name={brand} className="max-w-[130px]" />
              </SortableTh>
            ))}
            <RowActionsHeader />
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((row) => {
            const on = picked?.kind === "driver" && picked.name === row.driver;
            const leader = leaderOf(row);
            return (
              <tr key={row.driver} className={`group ${pickedRow(on)}`}>
                <td className="whitespace-nowrap">
                  <Pick on={on} onPick={() => onPick({ kind: "driver", name: row.driver })} className="py-1 font-medium">
                    {row.driver}
                  </Pick>
                </td>
                {row.values.map((cell) => {
                  const step = stepOf(cell.frequency);
                  return (
                    <td key={cell.brand} className="px-0.5! py-0.5!">
                      <span
                        title={`${cell.brand}: ${cell.frequency}`}
                        className="flex h-[34px] items-center justify-center gap-1.5 rounded-[5px]"
                        style={{ background: STEPS[step], color: step > 2 ? "var(--on-acc)" : "var(--ink)" }}
                      >
                        <span className="font-medium">{cell.frequency}</span>
                        {leader === cell.brand && <span className="text-[11px]">Leads</span>}
                      </span>
                    </td>
                  );
                })}
                <RowActionsCell item={() => itemFor(report, { kind: "driver", name: row.driver })} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ lists */

export function CitedDomains({ report }: { report: BrandPerfReport }) {
  const most = Math.max(1, ...report.topDomains.map((d) => d.count));
  const total = report.topDomains.reduce((sum, d) => sum + d.count, 0) || 1;
  return (
    <ul className="flex flex-col gap-2">
      {report.topDomains.map((d) => {
        const yours = d.domain === report.domain;
        return (
          <li key={d.domain} title={`${d.domain}: ${formatNumber(d.count)} (${Math.round((100 * d.count) / total)}%)`} className="flex flex-col gap-1">
            <span className="flex items-center justify-between gap-2">
              <span className={`flex min-w-0 items-center gap-1.5 ${yours ? "font-semibold" : ""}`}>
                {/* DataForSEO's list of the sites AI answers cite, so these show their own icons. Yours may have
                    come from AI chat. The sample's are made up, so there's nothing to ask for. */}
                <SiteIcon site={d.domain} untrusted={yours || !!report.demo} />
                <span className="min-w-0 truncate">{d.domain}</span>
                {yours && <span className="rn-tag shrink-0 font-normal">You</span>}
              </span>
              <span className="shrink-0 tabular-nums text-ink2">
                {Math.round((100 * d.count) / total)}% · <span className="font-semibold text-ink">{compact(d.count)}</span>
              </span>
            </span>
            <Meter share={d.count / most} color={yours ? "var(--acc)" : "var(--ref)"} />
          </li>
        );
      })}
    </ul>
  );
}

/** Each driver: how the answers feel about it, and how often it comes up. */
export function DriverList({ report, picked, onPick }: PickProps & { report: BrandPerfReport }) {
  return (
    <ul>
      {report.drivers.map((driver) => {
        const on = picked?.kind === "driver" && picked.name === driver.name;
        const tone = driver.sentiment === "positive" ? "ok" : driver.sentiment === "negative" ? "bad" : "off";
        return (
          <li key={driver.name} className="border-t border-line first:border-t-0">
            <Pick on={on} onPick={() => onPick({ kind: "driver", name: driver.name })} className={`flex w-full flex-col gap-1 rounded-none! px-4 py-2 focus-visible:-outline-offset-2! ${on ? "bg-tint" : "hover:bg-sunk"}`}>
              <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                <span className="font-medium">{driver.name}</span>
                <span className="flex items-center gap-2.5">
                  <StatusMark tone={tone}>{driver.sentiment === "positive" ? "Positive" : driver.sentiment === "negative" ? "Negative" : "Neutral"}</StatusMark>
                  <span className="min-w-6 text-right tabular-nums">{driver.frequency}</span>
                </span>
              </span>
              <Meter share={driver.frequency / 100} />
              {driver.note && (
                <span className="text-[11px] leading-4 text-ink2">
                  <SiteText untrusted>{driver.note}</SiteText>
                </span>
              )}
            </Pick>
          </li>
        );
      })}
    </ul>
  );
}
