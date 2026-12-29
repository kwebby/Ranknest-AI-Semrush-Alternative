"use client";

/**
 * The scan's points as a small map of buttons in the rank colours, to choose a point without going back
 * to the big map. Arrow keys move between points (the browser's own Tab order also works).
 */

import { useLayoutEffect, useRef, useState } from "react";
import { pointName } from "@/lib/local/grid/geometry";
import type { GridRunData } from "@/lib/local/grid/types";
import { valueAt, valueWords } from "./GridLayer";
import { CrownIcon, PIN_RING, RANK_FILL, RANK_INK, levelOf } from "./rankScale";

export function PointPicker({
  data,
  cid,
  selectedKey,
  onSelect,
  size = 232,
  who,
}: {
  data: GridRunData;
  cid: string;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  size?: number;
  who?: string;
}) {
  const cos = Math.cos((data.center.lat * Math.PI) / 180);
  const span = data.radiusKm / 111.32;
  const pin = Math.max(16, Math.min(40, Math.floor((size - 16) / data.size / 1.6)));
  const pad = pin / 2 + 4;
  const at = (p: { lat: number; lng: number }) => ({
    x: size / 2 + (((p.lng - data.center.lng) * cos) / span) * (size / 2 - pad),
    y: size / 2 - ((p.lat - data.center.lat) / span) * (size / 2 - pad),
  });
  const placed = data.points.map((p) => ({ p, ...at(p) }));
  // The nearest point in a direction, for the arrow keys.
  const move = (from: string, dx: number, dy: number) => {
    const a = placed.find((q) => q.p.key === from);
    if (!a) return null;
    let best: { key: string; d: number } | null = null;
    for (const b of placed) {
      const vx = b.x - a.x, vy = b.y - a.y;
      const along = vx * dx + vy * dy;
      if (along <= 1) continue;
      const d = along + 3 * Math.abs(vx * dy - vy * dx);
      if (!best || d < best.d) best = { key: b.p.key, d };
    }
    return best?.key ?? null;
  };
  return (
    <div role="group" aria-label="Choose a point of the scan" className="relative shrink-0 rounded-lg border border-line bg-sunk" style={{ width: size, height: size }}>
      {placed.map(({ p, x, y }) => {
        const v = valueAt(p, cid);
        const rank = typeof v === "number" || v === null ? v : undefined;
        const level = rank === undefined ? null : levelOf(rank);
        const on = p.key === selectedKey;
        return (
          <button
            key={p.key}
            type="button"
            data-point={p.key}
            aria-pressed={on}
            aria-label={`${pointName(p, data.shape)}: ${valueWords(v, who)}`}
            title={`${pointName(p, data.shape)}: ${valueWords(v, who)}`}
            onClick={() => onSelect(p.key)}
            onKeyDown={(e) => {
              const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
              if (!dir) return;
              e.preventDefault();
              e.stopPropagation();
              const next = move(p.key, dir[0], dir[1]);
              if (next) (e.currentTarget.parentElement?.querySelector(`[data-point="${next}"]`) as HTMLButtonElement | null)?.focus();
            }}
            className={`absolute flex items-center justify-center rounded-full font-semibold tabular-nums ${pin >= 32 ? "text-[13px]" : "text-[11px]"} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc ${on ? "outline-2 outline-offset-2 outline-ink" : ""}`}
            style={{
              left: x - pin / 2,
              top: y - pin / 2,
              width: pin,
              height: pin,
              background: level === null ? "var(--line2)" : RANK_FILL[level],
              color: level === null ? "var(--ink2)" : RANK_INK[level],
              boxShadow: `0 0 0 1.5px ${PIN_RING}`,
            }}
          >
            {rank === 1 && pin >= 20 && <CrownIcon className="absolute -top-3 left-1/2 -translate-x-1/2" />}
            {pin >= 18 ? (rank === undefined ? "" : (rank ?? "–")) : ""}
          </button>
        );
      })}
    </div>
  );
}

/** The picker as big as the space it's given (a flex item that grows), centred, square. */
export function PointPickerFill(props: Omit<Parameters<typeof PointPicker>[0], "size"> & { min?: number; max?: number }) {
  const { min = 220, max = 560, ...rest } = props;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(min);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setSize(Math.round(Math.max(min, Math.min(max, el.clientWidth - 16, el.clientHeight - 16))));
    const sizes = new ResizeObserver(fit);
    sizes.observe(el);
    fit();
    return () => sizes.disconnect();
  }, [min, max]);
  return (
    <div ref={box} className="relative min-h-0 flex-1" style={{ minHeight: min + 16 }}>
      <div className="absolute inset-0 flex items-center justify-center">
        <PointPicker {...rest} size={size} />
      </div>
    </div>
  );
}
