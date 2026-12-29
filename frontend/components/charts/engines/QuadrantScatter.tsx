"use client";

import { useId, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { formatNumber } from "@/lib/reports/meta";
import { MARK, moveBetweenMarks, useTip, useWidth } from "@/components/reports/kit";
import { CHIP_H, CHIP_INSET, QUADRANTS, cornerChips, countQuadrants, placeLabels, quadrantOf, scaleFor, trimmed, type QuadrantKey, type Scale } from "./math";
import { FOCUSABLE, Icon, NoData, TipBody } from "./parts";

/**
 * Points on two measures, split into four named corners: a query's position on Google across and on
 * Bing up, for example, with "Strong on both" in one corner. Each corner says how many points it holds.
 * The biggest points are named beside their dot; pointing at any dot, or the arrow keys, shows its values.
 */

export interface QuadrantPoint {
  label: string;
  /** Unique; the label when left out. */
  id?: string;
  x: number;
  y: number;
  /** Bigger points are drawn bigger and named first (impressions, say). */
  size?: number;
  icon?: ReactNode;
}

/** Each corner's name, as drawn: with reversed axes, top right is where both values are lowest. */
export type QuadrantNames = Record<QuadrantKey, string>;

export interface QuadrantScatterProps {
  points: readonly QuadrantPoint[];
  /** The chart's name for screen readers. */
  label: string;
  xLabel: string;
  yLabel: string;
  /** What a dot's size shows ("Impressions"). Without it every dot is the same size. */
  sizeLabel?: string;
  xSplit: number;
  ySplit: number;
  quadrants: QuadrantNames;
  /** Lower values to the right: for positions, where 1 is best. */
  xReversed?: boolean;
  /** Lower values at the top. */
  yReversed?: boolean;
  xDomain?: readonly [number, number];
  yDomain?: readonly [number, number];
  /** How many of the biggest points get their name beside them. */
  named?: number;
  color?: string;
  formatX?: (value: number) => string;
  formatY?: (value: number) => string;
  formatSize?: (value: number) => string;
  /** The plot's height in px. */
  height?: number;
  picked?: string | null;
  onPick?: (point: QuadrantPoint) => void;
}

/** The width the chart is laid out for until it has been measured (and when drawn on the server). */
const FALLBACK_W = 600;
const PAD = 12;
const NAME_H = 14;
const nameOf = (label: string): string => (label.length > 24 ? `${label.slice(0, 23)}…` : label);
const textWidth = (text: string): number => text.length * 6.2 + 4;

function axisFor(values: number[], split: number, reversed: boolean, given?: readonly [number, number]): Scale {
  if (given) return { lo: given[0], hi: given[1], ticks: scaleFor([given[1]], given[0]).ticks.filter((t) => t <= given[1]) };
  const min = Math.min(split, ...values);
  return scaleFor([...values, split], min < 0 ? min : reversed && min >= 1 ? 1 : 0);
}

export function QuadrantScatter({
  points,
  label,
  xLabel,
  yLabel,
  sizeLabel,
  xSplit,
  ySplit,
  quadrants,
  xReversed = false,
  yReversed = false,
  xDomain,
  yDomain,
  named = 8,
  color = "var(--s1)",
  formatX = (v) => trimmed(v),
  formatY = (v) => trimmed(v),
  formatSize = formatNumber,
  height = 260,
  picked = null,
  onPick,
}: QuadrantScatterProps) {
  const tip = useTip();
  const [ref, measured] = useWidth();
  const summaryId = useId();
  const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!valid.length) return <NoData chart="quadrant" label={label} />;

  const W = measured || FALLBACK_W;
  const H = height;
  const split = { xSplit, ySplit, xReversed, yReversed };
  const counts = countQuadrants(valid, split);
  const xs = axisFor(valid.map((p) => p.x), xSplit, xReversed, xDomain);
  const ys = axisFor(valid.map((p) => p.y), ySplit, yReversed, yDomain);
  const share = (v: number, s: Scale) => Math.max(0, Math.min(1, (v - s.lo) / (s.hi - s.lo || 1)));
  const px = (v: number) => PAD + (xReversed ? 1 - share(v, xs) : share(v, xs)) * (W - 2 * PAD);
  const py = (v: number) => PAD + (yReversed ? share(v, ys) : 1 - share(v, ys)) * (H - 2 * PAD);
  const biggest = Math.max(0, ...valid.map((p) => p.size ?? 0));
  const radius = (p: QuadrantPoint) => (sizeLabel && biggest > 0 ? 4 + Math.sqrt(Math.max(0, p.size ?? 0) / biggest) * 10 : 5);
  const idOf = (p: QuadrantPoint) => p.id ?? p.label;

  // Biggest first: drawn underneath, first to be named, and first for the keyboard.
  const order = [...valid].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  const dots = order.map((p) => ({ p, x: px(p.x), y: py(p.y), r: radius(p), corner: quadrantOf(p, split) }));

  // The corner names sit on chips inside the plot; the biggest points' names go wherever they fit, clear of them.
  const cornerText = (k: QuadrantKey) => `${quadrants[k]} · ${formatNumber(counts[k])}`;
  const chips = cornerChips({ topLeft: cornerText("topLeft"), topRight: cornerText("topRight"), bottomLeft: cornerText("bottomLeft"), bottomRight: cornerText("bottomRight") }, W, H);
  const top = dots.slice(0, Math.max(0, named));
  const spots = placeLabels(
    top.map((d) => ({ x: d.x, y: d.y, r: d.r, w: textWidth(nameOf(d.p.label)), h: NAME_H })),
    W,
    H,
    QUADRANTS.map((k) => chips[k]),
  );

  const info = (d: (typeof dots)[number]) => ({
    title: (
      <TipBody
        title={
          <>
            <Icon>{d.p.icon}</Icon>
            {d.p.label}
          </>
        }
        rows={[
          { label: xLabel, value: formatX(d.p.x) },
          { label: yLabel, value: formatY(d.p.y) },
          ...(sizeLabel && d.p.size !== undefined ? [{ label: sizeLabel, value: formatSize(d.p.size) }] : []),
        ]}
        note={quadrants[d.corner]}
      />
    ),
  });
  const said = (d: (typeof dots)[number]) =>
    `${d.p.label}: ${xLabel} ${formatX(d.p.x)}, ${yLabel} ${formatY(d.p.y)}${sizeLabel && d.p.size !== undefined ? `, ${sizeLabel} ${formatSize(d.p.size)}` : ""}. ${quadrants[d.corner]}.`;

  /** The dot nearest the pointer, within 18 px; the smallest wins a tie, as it's drawn on top. */
  const nearest = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const sx = r.width / W;
    let best: (typeof dots)[number] | null = null;
    let least = 18 * 18;
    for (const d of dots) {
      const dist = (d.x * sx - (e.clientX - r.left)) ** 2 + (d.y - (e.clientY - r.top)) ** 2;
      if (dist <= least) {
        least = dist;
        best = d;
      }
    }
    return best ? { d: best, x: r.left + best.x * sx, y: r.top + best.y } : null;
  };
  const entry = Math.max(0, dots.findIndex((d) => idOf(d.p) === picked));
  const xTicks = xs.ticks;
  const yTicks = ys.ticks;
  const summary =
    `${valid.length} ${valid.length === 1 ? "point" : "points"}, ${xLabel} across${xReversed ? " (lower to the right)" : ""} and ${yLabel} up${yReversed ? " (lower at the top)" : ""}, ` +
    `split at ${formatX(xSplit)} and ${formatY(ySplit)}. ` +
    QUADRANTS.map((k) => `${quadrants[k]}: ${formatNumber(counts[k])}`).join(". ") +
    `. A point on a split line counts with the right or top side.${sizeLabel ? ` Dot size shows ${sizeLabel.toLowerCase()}.` : ""}`;

  return (
    <div data-chart="quadrant" className="min-w-0">
      <div ref={tip.box} className="relative">
        <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-x-1.5 text-[11px] leading-4 text-ink3">
          <span />
          <span className="truncate pb-1 text-ink2">{yLabel}</span>
          <div aria-hidden className="relative" style={{ height: H }}>
            {yTicks.map((v) => (
              <span key={v} className="absolute right-0 -translate-y-1/2 tabular-nums" style={{ top: py(v) }}>
                {formatY(v)}
              </span>
            ))}
          </div>
          <div
            ref={ref}
            role="group"
            aria-label={label}
            aria-describedby={summaryId}
            onKeyDown={moveBetweenMarks}
            className="relative min-w-0 border-b border-l border-line2"
            style={{ height: H }}
            onPointerMove={(e) => {
              const hit = nearest(e);
              if (hit) tip.showAt(hit.x, hit.y - hit.d.r, hit.y + hit.d.r, info(hit.d));
              else tip.hide();
            }}
            onPointerLeave={tip.hide}
            onClick={(e) => {
              if (!onPick || (e.target as Element).closest("button")) return;
              const hit = nearest(e as unknown as PointerEvent<HTMLElement>);
              if (hit) onPick(hit.d.p);
            }}
          >
            <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
              {xTicks.map((v) => (
                <line key={`x${v}`} x1={px(v)} x2={px(v)} y1={0} y2={H} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              ))}
              {yTicks.map((v) => (
                <line key={`y${v}`} x1={0} x2={W} y1={py(v)} y2={py(v)} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              ))}
              <line x1={px(xSplit)} x2={px(xSplit)} y1={0} y2={H} stroke="var(--ink3)" strokeOpacity={0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <line x1={0} x2={W} y1={py(ySplit)} y2={py(ySplit)} stroke="var(--ink3)" strokeOpacity={0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            </svg>
            {dots.map((d, i) => {
              const on = idOf(d.p) === picked;
              const show = (e: FocusEvent<HTMLElement>) => {
                const r = e.currentTarget.getBoundingClientRect();
                tip.showAt(r.left + r.width / 2, r.top, r.bottom, info(d));
              };
              const look = {
                "data-mark": "",
                tabIndex: i === entry ? 0 : -1,
                "aria-label": said(d),
                onFocus: show,
                onBlur: tip.hide,
                style: {
                  left: `${(100 * d.x) / W}%`,
                  top: d.y,
                  width: 2 * d.r,
                  height: 2 * d.r,
                  backgroundColor: on ? "var(--acc)" : color,
                  borderColor: on ? "var(--ink)" : "var(--panel)",
                  opacity: on ? 1 : 0.85,
                },
              };
              const shape = "absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2";
              return onPick ? (
                <button key={idOf(d.p)} type="button" aria-pressed={on} onClick={() => onPick(d.p)} className={`${MARK} ${shape}`} {...look} />
              ) : (
                <span key={idOf(d.p)} role="img" className={`${FOCUSABLE} ${shape}`} {...look} />
              );
            })}
            {top.map((d, i) => {
              const at = spots[i];
              return at ? (
                <span key={idOf(d.p)} aria-hidden data-name className="pointer-events-none absolute whitespace-nowrap text-[11px] leading-[14px] text-ink" style={{ left: `${(100 * at.x) / W}%`, top: at.y }}>
                  {nameOf(d.p.label)}
                </span>
              ) : null;
            })}
            {/* Last, so no dot or name is ever drawn over a corner's name. */}
            {QUADRANTS.map((k) => (
              <span
                key={k}
                data-corner={k}
                aria-hidden
                className="pointer-events-none absolute z-[1] truncate rounded border border-line bg-panel px-1.5 text-[11px] leading-[18px] text-ink2"
                style={{
                  [k.startsWith("top") ? "top" : "bottom"]: CHIP_INSET,
                  [k.endsWith("Left") ? "left" : "right"]: CHIP_INSET,
                  height: CHIP_H,
                  maxWidth: `calc(50% - ${2 * CHIP_INSET}px)`,
                }}
              >
                {cornerText(k)}
              </span>
            ))}
          </div>
          <span />
          <div aria-hidden className="relative h-4">
            {xTicks.map((v) => (
              <span key={v} className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums" style={{ left: `${(100 * px(v)) / W}%` }}>
                {formatX(v)}
              </span>
            ))}
          </div>
          <span />
          <span className="flex flex-wrap justify-between gap-x-3 pt-0.5">
            <span className="text-ink3">{sizeLabel ? `Dot size shows ${sizeLabel.toLowerCase()}` : ""}</span>
            <span className="text-ink2">{xLabel}</span>
          </span>
        </div>
        {tip.card}
      </div>
      <p id={summaryId} className="sr-only">
        {summary}
      </p>
    </div>
  );
}
