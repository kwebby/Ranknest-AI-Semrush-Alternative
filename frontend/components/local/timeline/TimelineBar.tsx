"use client";

/**
 * The timeline's controls: Play / Pause, a step back and forward, a scrubber with a tick for every step,
 * and the step shown in words. Everything is a real control with a name; the scrubber says the date it's
 * on. Put `tl.onKeyDown` on the panel round it so Space and the arrows work anywhere in it.
 */

import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import type { ReactNode } from "react";
import type { Timeline } from "./useTimeline";

export function TimelineBar({
  tl,
  labels,
  details,
  label = "Timeline",
  aside,
  compact = false,
  className = "",
}: {
  tl: Timeline;
  /** Each step's name ("Dec 5"), oldest first: the scrubber's ticks and what it says. */
  labels: string[];
  /** What happened at each step ("2 scans, 1 review pull"), shown beside the date. */
  details?: string[];
  /** Names the controls for screen readers ("Local presence over time"). */
  label?: string;
  /** Anything else for the row (a keyword picker), at its end. */
  aside?: ReactNode;
  /** For a header or tab bar: a short scrubber, and what happened only on hover and to screen readers. */
  compact?: boolean;
  className?: string;
}) {
  const { count, index, playing } = tl;
  const single = count < 2;
  const name = labels[index] ?? "";
  const detail = details?.[index];
  const pct = (i: number) => (count < 2 ? 100 : (i / (count - 1)) * 100);
  return (
    // The keys work wherever the focus is in the bar, too (a panel round it doesn't handle them twice).
    <div role="group" aria-label={label} onKeyDown={tl.onKeyDown} className={`flex flex-wrap items-center ${compact ? "gap-x-2 gap-y-1" : "gap-x-3 gap-y-2"} ${className}`}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="rn-btn rn-btn-pri rn-btn-sm min-w-[76px]"
          onClick={tl.toggle}
          disabled={single}
          aria-pressed={playing}
          title={single ? "Play needs two moments or more" : playing ? "Pause (Space)" : tl.index >= count - 1 ? "Play from the start (Space)" : "Play (Space)"}
        >
          {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm" onClick={() => tl.step(-1)} disabled={single || index === 0} aria-label="Step back" title="Step back (←)">
          <ChevronLeft aria-hidden />
        </button>
        <button type="button" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm" onClick={() => tl.step(1)} disabled={single || index >= count - 1} aria-label="Step forward" title="Step forward (→)">
          <ChevronRight aria-hidden />
        </button>
      </div>
      <div className={`relative py-1 ${compact ? "w-[clamp(120px,14vw,220px)] shrink-0" : "min-w-[140px] flex-1"}`}>
        <input
          type="range"
          min={0}
          max={Math.max(0, count - 1)}
          step={1}
          value={index}
          disabled={single}
          onChange={(e) => tl.setIndex(Number(e.target.value))}
          aria-label="Moment shown"
          aria-valuetext={`${name}${detail ? `: ${detail}` : ""}, ${index + 1} of ${count}`}
          className="relative z-[1] block h-4 w-full cursor-pointer accent-(--acc) disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
        />
        {/* A tick for every step, under the track. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-[7px] bottom-0 h-1.5">
          {labels.map((l, i) => (
            <span key={`${i}-${l}`} className={`absolute bottom-0 h-1.5 w-px -translate-x-1/2 ${i <= index ? "bg-acc" : "bg-line2"}`} style={{ left: `${pct(i)}%` }} />
          ))}
        </div>
      </div>
      <p className={`min-w-0 text-[11px] leading-4 text-ink2 tabular-nums ${compact ? "whitespace-nowrap" : ""}`} aria-live={playing ? "off" : "polite"} title={compact && detail ? `${name}: ${detail}` : undefined}>
        <span className="font-medium text-ink">{name}</span>
        {detail && <span className={compact ? "sr-only" : ""}>: {detail}</span>}
        {!single && (
          <span className="text-ink3">
            {" "}
            · {index + 1} of {count}
          </span>
        )}
      </p>
      {aside}
    </div>
  );
}
