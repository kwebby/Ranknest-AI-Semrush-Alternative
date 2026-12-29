"use client";

/**
 * A grid scan's pins on the map: each point shows one business's rank there, as a number in its band's
 * colour ("20+" in a hollow ring when it isn't in the top 20). Drawn inside LocalMap, in screen pixels.
 *
 * Motion (none when the user asked for less): while a scan runs, a radar sweeps and pins lock in as
 * results arrive; a finished scan's pins drop in ring by ring from the centre; switching to another
 * business morphs colour and number pin by pin outwards (positions never move); comparing two scans
 * tweens each pin from one to the other, with a ghost ring where the rank moved a lot.
 */

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { pointName } from "@/lib/local/grid/geometry";
import { rankAt } from "@/lib/local/grid/metrics";
import type { GridPointData, GridRunData } from "@/lib/local/grid/types";
import type { MapApi } from "../map/LocalMap";
import { animate, useDelayed } from "../map/motion";
import { bandOf, type RankBand } from "../ui";
import { CrownMark, PIN_RING, RANK_FILL, RANK_INK, levelOf, type RankLevel } from "./rankScale";

export type GridShapeData = Pick<GridRunData, "points" | "shape" | "radiusKm" | "size" | "center">;

/** What a pin shows: a rank, not in the top 20, or no result (and why). */
export type PinValue = number | null | "waiting" | "failed";

export function valueAt(p: GridPointData, cid: string): PinValue {
  const r = rankAt(p, cid);
  if (r !== undefined) return r;
  return p.status === "failed" || p.status === "unconfirmed" || p.status === "skipped" ? "failed" : "waiting";
}

export function valueWords(v: PinValue, who?: string): string {
  const name = who ? `${who}: ` : "";
  if (v === "waiting") return "waiting for the result";
  if (v === "failed") return "no result";
  return v === null ? `${name}not in the top 20` : `${name}rank ${v}`;
}

const levelOfValue = (v: PinValue): RankLevel | null => (typeof v === "number" || v === null ? levelOf(v) : null);

/** Heat colours by band: the heatmap scale, darker for better ranks. */
const HEAT_LEVEL: Record<RankBand, number> = { top: 4, mid: 3, low: 2, none: 1 };

const bandOfValue = (v: PinValue): RankBand | null => (typeof v === "number" || v === null ? bandOf(v) : null);

/** Pixels between neighbouring points. */
export function stepPx(data: GridShapeData, pxPerKm: number): number {
  const half = Math.max(1, (data.size - 1) / 2);
  return (data.radiusKm / half) * pxPerKm * (data.shape === "circle" ? 0.78 : 1);
}

function GridPin({
  x,
  y,
  r,
  value,
  label,
  centre,
  selected,
  hovered,
  dimmed,
  halo,
  delay,
  dropKey,
  running,
  reduced,
  interactive,
  tween,
  onSelect,
  onHover,
}: {
  x: number;
  y: number;
  r: number;
  value: PinValue;
  label: string;
  centre: boolean;
  selected: boolean;
  hovered: boolean;
  dimmed: boolean;
  halo: boolean;
  delay: number;
  dropKey: string;
  running: boolean;
  reduced: boolean;
  interactive: boolean;
  /** Comparing: where this pin comes from, and how far along (0–1). */
  tween?: { from: PinValue; t: number } | null;
  onSelect?: () => void;
  onHover?: (on: boolean) => void;
}) {
  const inner = useRef<SVGGElement>(null);
  const flash = useRef<SVGCircleElement>(null);
  const shownKey = useDelayed(String(value), tween ? 0 : delay, reduced);
  const shown: PinValue = shownKey === "null" ? null : shownKey === "waiting" || shownKey === "failed" ? shownKey : Number(shownKey);
  const before = useRef<string | null>(null);

  // A finished scan's pins drop in, ring by ring.
  useLayoutEffect(() => {
    if (running) return;
    animate(inner.current, [{ transform: "translateY(-16px) scale(0.35)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 420, delay, easing: "cubic-bezier(.2,1.35,.45,1)", fill: "backwards" }, reduced);
    // Only when another scan is shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropKey]);

  // A result arriving locks in with a pop and a ring; another business's rank pops in.
  useEffect(() => {
    const was = before.current;
    before.current = shownKey;
    if (was === null || was === shownKey || tween) return;
    if (was === "waiting") {
      animate(inner.current, [{ transform: "scale(1.45)" }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,1.4,.4,1)" }, reduced);
      animate(flash.current, [{ opacity: 0.7, transform: "scale(1)" }, { opacity: 0, transform: "scale(2.1)" }], { duration: 650, easing: "ease-out" }, reduced);
    } else {
      animate(inner.current, [{ transform: "scale(0.6)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.2,1.3,.4,1)" }, reduced);
    }
  }, [shownKey, tween, reduced]);

  const t = tween?.t ?? 1;
  const level = levelOfValue(shown);
  const fromLevel = tween ? levelOfValue(tween.from) : null;
  // Comparing: the colour slides from the old step to the new; the number switches halfway.
  const fill =
    level === null ? "none" : tween && fromLevel !== null && fromLevel !== level ? `color-mix(in srgb, ${RANK_FILL[fromLevel]}, ${RANK_FILL[level]} ${Math.round(t * 100)}%)` : RANK_FILL[level];
  const showing: PinValue = tween && t < 0.5 ? tween.from : shown;
  const showingLevel = levelOfValue(showing);
  const bump = tween && tween.from !== shown ? 1 + 0.22 * Math.sin(Math.PI * t) : 1;
  const text = typeof showing === "number" ? String(showing) : showing === null ? "20+" : "";
  const small = r < 10;
  const band = bandOfValue(shown);
  const select = () => onSelect?.();
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select();
    }
  };

  return (
    <g
      transform={`translate(${x} ${y})`}
      {...(interactive
        ? { role: "button", tabIndex: 0, "aria-label": label, "aria-pressed": selected, "data-pin": "", onClick: select, onKeyDown: keys, onMouseEnter: () => onHover?.(true), onMouseLeave: () => onHover?.(false), onFocus: () => onHover?.(true), onBlur: () => onHover?.(false) }
        : { "aria-hidden": true })}
      className={`group outline-none ${interactive ? "cursor-pointer" : ""}`}
      style={{ opacity: dimmed ? 0.2 : 1, transition: reduced ? undefined : "opacity 260ms" }}
    >
      <circle ref={flash} r={r} fill="none" stroke={level !== null ? RANK_FILL[level] : "var(--ref)"} strokeWidth={2} opacity={0} style={{ transformBox: "fill-box", transformOrigin: "center" }} />
      <g ref={inner} style={{ transformBox: "fill-box", transformOrigin: "center" }}>
        <g transform={bump !== 1 ? `scale(${bump})` : undefined}>
          {halo && band && level !== null && <circle r={r + 5} fill="none" stroke={RANK_FILL[level]} strokeWidth={2} opacity={0.6} />}
          {shown === "waiting" ? (
            <circle r={4} fill="var(--ref)" opacity={0.55} />
          ) : shown === "failed" ? (
            <>
              <circle r={Math.max(6, r * 0.6)} fill="var(--panel)" stroke="var(--ref)" strokeWidth={1.5} strokeDasharray="2.5 2" />
              <path d="M-3 0H3" stroke="var(--ink2)" strokeWidth={1.5} />
            </>
          ) : (
            <>
              <circle r={r} fill={fill} strokeWidth={1.5} style={{ stroke: PIN_RING, transition: reduced || tween ? undefined : "fill 280ms" }} />
              {!small && text && (
                <text textAnchor="middle" dy="0.36em" fontSize={text.length > 2 ? 10.5 : 11} fontWeight={600} fill={showingLevel === null ? "var(--ink2)" : RANK_INK[showingLevel]} className="tabular-nums" pointerEvents="none">
                  {text}
                </text>
              )}
              {/* #1 ("king"): a crown above the pin. */}
              {showing === 1 && <CrownMark x={0} y={-r - 1} size={Math.max(11, r * 1.05)} />}
            </>
          )}
          {centre && <circle r={r + 3} fill="none" stroke="var(--acc)" strokeWidth={2.5} />}
          {(selected || hovered) && <circle r={r + (centre ? 6.5 : 4)} fill="none" stroke="var(--ink)" strokeWidth={selected ? 2 : 1.25} />}
          <circle className="opacity-0 group-focus-visible:opacity-100" r={r + 8} fill="none" stroke="var(--acc-ink)" strokeWidth={2} strokeDasharray="3 2" />
        </g>
      </g>
    </g>
  );
}

export function GridLayer({
  map,
  data,
  subject,
  subjectName,
  running = false,
  dropKey,
  stagger = 70,
  selectedKey = null,
  hoverKey = null,
  onSelect,
  onHover,
  spotlight = false,
  heat = false,
  compare = null,
  halos = false,
  interactive = true,
  preview = false,
}: {
  map: MapApi;
  data: GridShapeData;
  /** The business whose ranks the pins show. */
  subject: string;
  subjectName?: string;
  running?: boolean;
  /** A new value drops the pins in again. */
  dropKey: string;
  /** Milliseconds per ring when the subject changes. */
  stagger?: number;
  selectedKey?: string | null;
  hoverKey?: string | null;
  onSelect?: (key: string) => void;
  onHover?: (key: string | null) => void;
  spotlight?: boolean;
  heat?: boolean;
  /** Tween from another scan of the same grid (`t` 0 → 1). */
  compare?: { from: GridShapeData; t: number } | null;
  /** Rings over the subject's top-3 points. */
  halos?: boolean;
  interactive?: boolean;
  /** Points not scanned yet: hollow dots showing where the searches will be made. */
  preview?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const step = stepPx(data, map.pxPerKm);
  const r = Math.max(7, Math.min(13, step * 0.42));
  const [cx, cy] = map.at(data.center.lat, data.center.lng);
  const fromByKey = compare ? new Map(compare.from.points.map((p) => [p.key, p])) : null;

  if (preview) {
    return (
      <g aria-hidden>
        {data.points.map((p) => {
          const [x, y] = map.at(p.lat, p.lng);
          return <circle key={p.key} cx={x} cy={y} r={p.ring === 0 ? 6 : 4.5} fill="var(--panel)" stroke={p.ring === 0 ? "var(--acc)" : "var(--ink3)"} strokeWidth={1.5} strokeDasharray={p.ring === 0 ? undefined : "2.5 2"} />;
        })}
      </g>
    );
  }

  const radiusPx = data.radiusKm * map.pxPerKm;
  return (
    <g>
      {heat && (
        // Flat cells in the heatmap colours (--h1 not found … --h4 top 3), softened a little at the
        // edges: no gradient fills.
        <g aria-hidden>
          <defs>
            <filter id={`heat-${id}`} filterUnits="userSpaceOnUse" x={0} y={0} width={map.box.width} height={map.box.height}>
              <feGaussianBlur stdDeviation={Math.max(2, step * 0.12)} />
            </filter>
          </defs>
          <g filter={`url(#heat-${id})`} opacity={0.6}>
            {data.points.map((p) => {
              const band = bandOfValue(valueAt(p, subject));
              if (!band) return null;
              const [x, y] = map.at(p.lat, p.lng);
              const fill = `var(--h${HEAT_LEVEL[band]})`;
              return data.shape === "square" ? (
                <rect key={p.key} x={x - step / 2} y={y - step / 2} width={step} height={step} fill={fill} />
              ) : (
                <circle key={p.key} cx={x} cy={y} r={Math.max(8, step * 0.62)} fill={fill} />
              );
            })}
          </g>
        </g>
      )}

      {running && (
        <g transform={`translate(${cx} ${cy})`} aria-hidden>
          <circle r={radiusPx * 1.08} fill="none" stroke="var(--acc)" strokeWidth={1} strokeDasharray="3 6" opacity={0.6} />
          {!map.reduced && (
            <g>
              {/* A flat, see-through wedge with a leading edge: no gradient. */}
              <path
                d={`M0 0 L${radiusPx * 1.08 * Math.cos(-Math.PI / 4)} ${radiusPx * 1.08 * Math.sin(-Math.PI / 4)} A${radiusPx * 1.08} ${radiusPx * 1.08} 0 0 1 ${radiusPx * 1.08} 0 Z`}
                fill="var(--acc)"
                fillOpacity={0.14}
              />
              <line x1={0} y1={0} x2={radiusPx * 1.08} y2={0} stroke="var(--acc)" strokeWidth={1.5} opacity={0.8} />
              <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="2.6s" repeatCount="indefinite" />
            </g>
          )}
        </g>
      )}

      {compare &&
        data.points.map((p) => {
          // A ghost ring in the old colour where the rank moved a lot (5 or more, or in or out of the top 20).
          const was = fromByKey?.get(p.key);
          if (!was) return null;
          const a = valueAt(was, subject), b = valueAt(p, subject);
          if (typeof a !== "number" && a !== null) return null;
          if (typeof b !== "number" && b !== null) return null;
          const big = (a === null) !== (b === null) || (a !== null && b !== null && Math.abs(a - b) >= 5);
          if (!big || compare.t <= 0) return null;
          const [x, y] = map.at(p.lat, p.lng);
          return <circle key={`ghost-${p.key}`} aria-hidden cx={x} cy={y} r={r + 3 + 7 * compare.t} fill="none" stroke={RANK_FILL[levelOf(a)]} strokeWidth={2} strokeDasharray="3 3" opacity={0.85 * compare.t} />;
        })}

      {data.points.map((p) => {
        const [x, y] = map.at(p.lat, p.lng);
        const value = valueAt(p, subject);
        const was = fromByKey?.get(p.key);
        const from = was ? valueAt(was, subject) : null;
        const top3 = typeof value === "number" && value <= 3;
        return (
          <GridPin
            key={p.key}
            x={x}
            y={y}
            r={r}
            value={value}
            label={`${pointName(p, data.shape)}: ${valueWords(value, subjectName)}`}
            centre={p.ring === 0}
            selected={selectedKey === p.key}
            hovered={hoverKey === p.key}
            dimmed={spotlight && !top3}
            halo={(spotlight || halos) && top3}
            delay={p.ring * stagger}
            dropKey={dropKey}
            running={running}
            reduced={map.reduced}
            interactive={interactive}
            tween={compare && was ? { from, t: compare.t } : null}
            onSelect={() => onSelect?.(p.key)}
            onHover={(on) => onHover?.(on ? p.key : null)}
          />
        );
      })}
    </g>
  );
}
