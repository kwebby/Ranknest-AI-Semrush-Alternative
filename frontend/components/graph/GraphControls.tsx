"use client";

import { useState, useSyncExternalStore, type Ref } from "react";
import { Minus, Pause, Play, Plus } from "lucide-react";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import { dayDate, type GraphSpan } from "./growth";
import type { GraphMotion, GraphReading, GraphSpeed, Readings } from "./motion";

/**
 * What floats over a live graph: its readings, the zoom buttons and the animation bar.
 *
 * Each part reads the engine's readings itself (up to four times a second), so the numbers can
 * change without drawing the graph's component again.
 */

const useReading = (readings: Readings): GraphReading => useSyncExternalStore(readings.subscribe, readings.get, readings.initial);

const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** Nodes, links, frames a second and signals a minute. Left out when the graph is narrow. */
export function GraphReadings({ readings }: { readings: Readings }) {
  const r = useReading(readings);
  if (!r.wide) return null;
  const items = [
    { name: "nodes", value: r.nodes.toLocaleString(), width: "1ch" },
    { name: "links", value: r.links.toLocaleString(), width: "1ch" },
    { name: "fps", value: String(r.fps), width: "2ch", title: "Frames a second" },
    { name: "signals/min", value: r.signals.toLocaleString(), width: "3ch" },
  ];
  return (
    <dl aria-label="Graph readings" className="flex h-[38px] items-center gap-3.5 rounded-lg border border-line2 bg-panel px-3 font-mono text-xs">
      {items.map((item) => (
        <div key={item.name} title={item.title} className="flex items-center gap-1.5 whitespace-nowrap">
          <dt className="text-ink3">{item.name}</dt>
          <dd className="text-right text-ink" style={{ minWidth: item.width }}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Zoom out, the zoom itself (press it to fit everything in view), and zoom in. */
export function GraphZoom({ readings, onZoom, onFit }: { readings: Readings; onZoom: (factor: number) => void; onFit: () => void }) {
  const { zoom } = useReading(readings);
  return (
    <div role="group" aria-label="Zoom" className="flex h-[38px] items-center gap-0.5 rounded-lg border border-line2 bg-panel px-1">
      <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => onZoom(1 / 1.35)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
        <Minus aria-hidden />
      </button>
      <button
        type="button"
        title="Fit to view (F)"
        aria-label={`Fit to view. Zoom is ${zoom}%`}
        onClick={onFit}
        className="rn-btn rn-btn-quiet rn-btn-sm w-14 px-0 font-mono"
      >
        {zoom}%
      </button>
      <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => onZoom(1.35)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
        <Plus aria-hidden />
      </button>
    </div>
  );
}

const SPEED_OPTIONS: SegmentedOption<string>[] = [
  { value: "0.5", label: "0.5x", title: "Half speed" },
  { value: "1", label: "1x", title: "Normal speed" },
  { value: "2", label: "2x", title: "Double speed" },
];

/** The design's animation bar. */
export function GraphBar({
  ref,
  readings,
  motion,
  onMotion,
  onReplay,
  onDay,
  headRef,
}: {
  ref: Ref<HTMLDivElement>;
  readings: Readings;
  motion: GraphMotion;
  onMotion: (patch: Partial<GraphMotion>) => void;
  onReplay: () => void;
  /** A day on the timeline (1 is the first), or null for now. */
  onDay: (day: number | null) => void;
  /** The playhead, which the engine moves during a replay. */
  headRef: Ref<HTMLSpanElement>;
}) {
  const r = useReading(readings);
  const play = motion.play ? "Pause the animation" : "Play the animation";
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Animation controls"
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-line2 bg-panel py-[5px] pl-[5px] pr-2 text-xs"
    >
      {r.still ? (
        <span role="status" className="px-2 text-ink2">
          Reduced motion is on, so the graph stays still.
        </span>
      ) : (
        <>
          <button type="button" aria-label={play} title={play} onClick={() => onMotion({ play: !motion.play })} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            {motion.play ? <Pause aria-hidden fill="currentColor" strokeWidth={0} className="size-4!" /> : <Play aria-hidden fill="currentColor" strokeWidth={0} className="size-4!" />}
          </button>
          <Segmented
            label="Speed"
            size="sm"
            options={SPEED_OPTIONS}
            value={String(motion.speed)}
            onChange={(speed) => onMotion({ speed: Number(speed) as GraphSpeed })}
          />
        </>
      )}
      {r.span && (
        <>
          {!r.still && (
            <button
              type="button"
              aria-pressed={r.growing}
              aria-label="Replay growth from the start"
              title="Replay growth from the start, in the order things were added"
              onClick={onReplay}
              className={`rn-btn rn-btn-sm px-2 ${r.growing ? "border-acc bg-tint" : "rn-btn-quiet text-ink"}`}
            >
              Replay
            </button>
          )}
          <Timeline span={r.span} day={r.day} nodes={r.nodes} onDay={onDay} headRef={headRef} />
          <button type="button" aria-pressed={r.day === null} title="Return to now" onClick={() => onDay(null)} className="rn-chip">
            Live
          </button>
        </>
      )}
      <div role="group" aria-label="Effects" className="ml-auto flex flex-wrap items-center gap-1">
        <Effect label="Signals" title="Show signals moving along the links" on={motion.signals && !r.still} disabled={r.still} onClick={() => onMotion({ signals: !motion.signals })} />
        <Effect label="Lean" name="Pointer lean" title="Nodes lean away from the pointer" on={motion.lean && !r.still} disabled={r.still} onClick={() => onMotion({ lean: !motion.lean })} />
        <Effect label="Labels" title="Name the most important nodes" on={motion.labels} onClick={() => onMotion({ labels: !motion.labels })} />
        <Effect
          label="Cloud"
          name="Cluster cloud"
          title="Draw the nodes as a soft cloud, or as solid shapes"
          on={motion.cloud}
          onClick={() => onMotion({ cloud: !motion.cloud })}
        />
      </div>
    </div>
  );
}

function Effect({ label, name, title, on, disabled, onClick }: { label: string; name?: string; title: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} aria-label={name} title={title} disabled={disabled} onClick={onClick} className="rn-chip px-2">
      {label}
    </button>
  );
}

/** The bars before or after the playhead, as one path in a 600 × 24 box. */
function barsPath(bars: readonly number[], keep: (middle: number) => boolean): string {
  const top = Math.max(...bars, 1);
  const w = 600 / bars.length;
  return bars
    .map((n, i) => {
      if (!keep((i + 0.5) * w)) return "";
      const tall = n ? Math.max(3, (n / top) * 24) : 1;
      return `M${(i * w + 1).toFixed(1)} 24v-${tall.toFixed(1)}h${(w - 2).toFixed(1)}v${tall.toFixed(1)}z`;
    })
    .join("");
}

/** How the graph grew: drag, or use the arrow keys, to see it on an earlier day. */
function Timeline({
  span,
  day,
  nodes,
  onDay,
  headRef,
}: {
  span: GraphSpan;
  day: number | null;
  nodes: number;
  onDay: (day: number | null) => void;
  headRef: Ref<HTMLSpanElement>;
}) {
  const at = day ?? span.days;
  const x = (at / span.days) * 600;
  const date = dayDate(span, day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const shown = count(nodes, "node");
  // While it's dragged, the handle follows the pointer rather than the next reading.
  const [drag, setDrag] = useState<number | null>(null);
  return (
    <>
      <div className="relative h-[30px] min-w-24 flex-1 basis-24 rounded-[5px] bg-sunk has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-acc">
        <div aria-hidden className="absolute inset-x-2 inset-y-1">
          <svg width="100%" height="100%" viewBox="0 0 600 24" preserveAspectRatio="none" className="block">
            <path d={barsPath(span.bars, (m) => m > x)} fill="var(--line2)" />
            <path d={barsPath(span.bars, (m) => m <= x)} fill="var(--acc)" />
          </svg>
          <span ref={headRef} className="absolute -inset-y-1 -ml-px w-0.5 bg-ink" style={{ left: `${((at / span.days) * 100).toFixed(2)}%` }} />
        </div>
        <input
          type="range"
          aria-label="Growth timeline"
          aria-valuetext={`${date}, ${shown}`}
          title="Drag to see the graph on an earlier day. The bars show how much was added."
          min={1}
          max={span.days}
          step={1}
          value={drag ?? Math.max(1, Math.ceil(at))}
          onChange={(e) => {
            const next = Number(e.target.value);
            if (!Number.isFinite(next)) return;
            setDrag(next);
            onDay(next >= span.days ? null : next);
          }}
          onPointerUp={() => setDrag(null)}
          onKeyUp={() => setDrag(null)}
          onBlur={() => setDrag(null)}
          className="absolute inset-0 m-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </div>
      <span className="min-w-[12ch] whitespace-nowrap font-mono text-ink">{date}</span>
      <span className="min-w-[9ch] whitespace-nowrap font-mono text-ink2">{shown}</span>
    </>
  );
}
