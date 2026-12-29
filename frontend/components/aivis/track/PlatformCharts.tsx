"use client";

import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { PLATFORM_LABEL, type PlatformSummary, type TrendPoint, type VisPlatform } from "@/lib/geo/visibility/types";
import { answerRate, partsOf, ratePoints, scaleTop, stretches, type RatePoint } from "./figures";
import { PlatformName, dateOf, dayOf, fmt, pct, pickCls } from "./ui";

/**
 * Each platform side by side: how many answers cite you, the line after each run, and the counts.
 * Every line has the same scale, so the platforms compare. Pointing at one run shows that run on
 * every platform, and the left and right arrow keys do the same. The trend table has the same numbers.
 */

/** What an answer can be, in the report's order. The parts add up to Checked. */
export const PARTS: { key: "cited" | "mentioned" | "absent" | "noAnswer"; label: string; tone: StatusTone; fill: string }[] = [
  { key: "cited", label: "Cited", tone: "ok", fill: "var(--ok)" },
  { key: "mentioned", label: "Named, not linked", tone: "mid", fill: "var(--mid)" },
  { key: "absent", label: "Absent", tone: "bad", fill: "var(--bad)" },
  { key: "noAnswer", label: "No AI answer", tone: "off", fill: "var(--line2)" },
];

export function PlatformCharts({ platforms, trend, picked, onPick }: { platforms: PlatformSummary[]; trend: TrendPoint[]; picked: VisPlatform | null; onPick: (p: VisPlatform) => void }) {
  // The run being pointed at, on every chart. The newest one otherwise.
  const [at, setAt] = useState<number | null>(null);
  const series = platforms.map((p) => ratePoints(trend, p.platform));
  const top = scaleTop(series.flat().map((p) => p?.rate ?? 0));
  const drawn = trend.length > 1;
  const run = at === null ? trend.length - 1 : Math.min(at, trend.length - 1);

  return (
    <section aria-labelledby="aivis-platforms" className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-1.5 text-xs">
        <h2 id="aivis-platforms" className="font-semibold text-ink">
          {drawn ? "Checked keywords that cite you, after each run" : "Each platform"}
        </h2>
        <span className="text-[11px] text-ink2">
          {drawn ? `All checks so far. Every chart uses the same 0 to ${Math.round(top * 100)}% scale.` : "The trend appears after the second run of this keyword set."}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-px bg-line">
        {platforms.map((p, i) => {
          const on = picked === p.platform;
          const rate = answerRate(p);
          const parts = PARTS.filter((part) => p[part.key] > 0);
          return (
            <div key={p.platform} className={`flex min-w-0 flex-col gap-3 px-3.5 pt-2.5 pb-4 text-xs ${on ? "bg-tint" : "bg-panel"}`}>
              <div>
                <button type="button" aria-pressed={on} onClick={() => onPick(p.platform)} className={`font-medium text-ink ${pickCls}`}>
                  <PlatformName platform={p.platform} />
                </button>
                <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-[11px] text-ink2">
                  <span className="text-[20px] leading-[26px] font-semibold text-ink">{pct(rate, 0)}</span> of answers cite you
                </p>
              </div>
              {drawn && <RateChart name={PLATFORM_LABEL[p.platform]} points={series[i]} trend={trend} top={top} run={run} onRun={setAt} sunk={on} />}
              <div className="mt-auto flex flex-col gap-2">
                <div role="img" aria-label={`${PLATFORM_LABEL[p.platform]}, ${fmt(p.checked)} checked: ${PARTS.map((part) => `${fmt(p[part.key])} ${part.label.toLowerCase()}`).join(", ")}`} className="flex h-2 gap-0.5 overflow-hidden rounded-sm bg-line">
                  {parts.map((part) => (
                    <span key={part.key} title={`${part.label}: ${fmt(p[part.key])} of ${fmt(partsOf(p))}`} style={{ flex: `${p[part.key]} 1 0`, background: part.fill }} />
                  ))}
                </div>
                <dl className="flex flex-col gap-1">
                  <Row label="Checked" value={fmt(p.checked)} strong />
                  {PARTS.map((part) => (
                    <Row key={part.key} label={<StatusMark tone={part.tone}>{part.label}</StatusMark>} value={fmt(p[part.key])} />
                  ))}
                  {p.failed + p.skipped > 0 && <Row label="Failed / skipped" value={`${fmt(p.failed)} / ${fmt(p.skipped)}`} />}
                  <Row label="Avg position" value={p.avgPosition != null ? `#${p.avgPosition}` : "—"} />
                  <Row label="Share of citations" value={pct(p.share)} />
                </dl>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Row({ label, value, strong }: { label: React.ReactNode; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className={`min-w-0 ${strong ? "font-semibold text-ink" : "text-ink2"}`}>{label}</dt>
      <dd className={`shrink-0 text-ink tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{value}</dd>
    </div>
  );
}

const read = (p: RatePoint | null) => (p ? `${pct(p.rate, 0)}, ${fmt(p.cited)} of ${fmt(p.checked)}` : "not checked");

function RateChart({
  name,
  points,
  trend,
  top,
  run,
  onRun,
  sunk,
}: {
  name: string;
  points: (RatePoint | null)[];
  trend: TrendPoint[];
  top: number;
  run: number;
  onRun: (run: number | null) => void;
  sunk: boolean;
}) {
  const last = trend.length - 1;
  const x = (i: number) => (i / last) * 100;
  const y = (rate: number) => 100 - (rate / top) * 100;
  const shown = points[run];

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width) onRun(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width) * last))));
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = { ArrowLeft: run - 1, ArrowRight: run + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onRun(Math.max(0, Math.min(last, to)));
  };

  return (
    <div>
      <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-1.5 gap-y-1 text-[11px] leading-4 text-ink3">
        <div aria-hidden className="-my-2 flex flex-col justify-between text-right">
          {[top, top / 2, 0].map((v) => (
            <span key={v}>{Math.round(v * 100)}%</span>
          ))}
        </div>
        <div
          role="slider"
          aria-label={`${name}: checked keywords that cite you, after each run`}
          aria-valuemin={1}
          aria-valuemax={trend.length}
          aria-valuenow={run + 1}
          aria-valuetext={`${dateOf(trend[run].at)}: ${read(shown)}`}
          tabIndex={0}
          onPointerMove={move}
          onPointerLeave={() => onRun(null)}
          onBlur={() => onRun(null)}
          onKeyDown={key}
          className="relative h-[104px] rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-acc"
        >
          <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible" className="block h-full w-full">
            <path d="M0 0H100M0 50H100M0 100H100" fill="none" stroke={sunk ? "var(--line2)" : "var(--line)"} vectorEffect="non-scaling-stroke" />
            {stretches(points).map(({ from, points: line }) =>
              line.length > 1 ? (
                <polyline key={from} points={line.map((p, i) => `${x(from + i).toFixed(2)},${y(p.rate).toFixed(2)}`).join(" ")} fill="none" stroke="var(--s1)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              ) : null,
            )}
          </svg>
          {/* A run on its own, with none beside it to join, is a dot. */}
          {stretches(points).map(({ from, points: line }) =>
            line.length === 1 ? <span key={from} aria-hidden className="pointer-events-none absolute -mt-[3px] -ml-[3px] size-1.5 rounded-full bg-s1" style={{ left: `${x(from)}%`, top: `${y(line[0].rate)}%` }} /> : null,
          )}
          <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-ink3" style={{ left: `${x(run)}%` }} />
          {shown && <span aria-hidden className="pointer-events-none absolute -mt-[5px] -ml-[5px] size-2.5 rounded-full border-2 border-panel bg-s1" style={{ left: `${x(run)}%`, top: `${y(shown.rate)}%` }} />}
        </div>
        <span />
        <div aria-hidden className="flex justify-between gap-2 whitespace-nowrap">
          <span>{dayOf(trend[0].at)}</span>
          <span>{dayOf(trend[last].at)}</span>
        </div>
      </div>
      <p className={`mt-2 rounded-md px-2.5 py-1.5 text-xs ${sunk ? "bg-panel" : "bg-raise"}`}>
        <span className="font-medium text-ink">
          {dayOf(trend[run].at)}: {shown ? pct(shown.rate, 0) : "—"}
        </span>{" "}
        <span className="text-[11px] text-ink2">{shown ? `${fmt(shown.cited)} of ${fmt(shown.checked)} checked` : "not checked"}</span>
      </p>
    </div>
  );
}

