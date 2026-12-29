"use client";

/**
 * Pins shared by the Local maps: the business itself and other places. Grid pins (a rank in a band
 * colour) are in components/local/grid/GridLayer.tsx. Every pin a user can act on is a button with a
 * name, reachable with Tab, and draws its own focus ring.
 */

import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { animate } from "./motion";

export const pressKeys = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
};

/** The business: a teardrop in the accent colour, its tip on the place. */
export function YouMarker({ x, y, name, onSelect, selected = false, size = 1 }: { x: number; y: number; name: string; onSelect?: () => void; selected?: boolean; size?: number }) {
  const s = size;
  const body = (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse cx={0} cy={1} rx={6} ry={2.2} fill="var(--ink)" opacity={0.18} />
      <path d="M0 0 C-3 -7 -11 -12 -11 -21 A11 11 0 1 1 11 -21 C11 -12 3 -7 0 0Z" fill="var(--acc)" stroke="var(--panel)" strokeWidth={1.5} />
      <rect x={-5} y={-25} width={10} height={8} rx={1.5} fill="var(--on-acc)" />
      <path d="M-6 -25 L0 -29.5 L6 -25Z" fill="var(--on-acc)" />
      {selected && <circle cx={0} cy={-21} r={15.5} fill="none" stroke="var(--acc)" strokeWidth={2} />}
      <circle className="opacity-0 group-focus-visible:opacity-100" cx={0} cy={-21} r={16} fill="none" stroke="var(--acc-ink)" strokeWidth={2} strokeDasharray="3 2" />
    </g>
  );
  if (!onSelect) return <g aria-label={`You: ${name}`} role="img">{body}</g>;
  return (
    <g role="button" tabIndex={0} aria-label={`You: ${name}`} aria-pressed={selected} data-pin className="group cursor-pointer outline-none" onClick={onSelect} onKeyDown={pressKeys(onSelect)}>
      {body}
    </g>
  );
}

/**
 * Another place: a small circle with its first letter. Solid when seen in your scans, hollow when only a
 * nearby-business search found it, a ring when you follow it. The chosen one is bigger with a ring.
 */
export function PlaceMarker({
  x,
  y,
  name,
  label,
  kind,
  watched = false,
  selected = false,
  hovered = false,
  dimmed = false,
  onSelect,
  onHover,
  dropDelay = 0,
  reduced = false,
}: {
  x: number;
  y: number;
  name: string;
  label: string;
  kind: "scan" | "nearby";
  watched?: boolean;
  selected?: boolean;
  hovered?: boolean;
  dimmed?: boolean;
  onSelect: () => void;
  onHover?: (on: boolean) => void;
  dropDelay?: number;
  reduced?: boolean;
}) {
  const inner = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    animate(inner.current, [{ transform: "translateY(-10px) scale(0.4)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 360, delay: dropDelay, easing: "cubic-bezier(.2,1.4,.4,1)", fill: "backwards" }, reduced);
    // Once, when the pin first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const r = selected ? 11 : hovered ? 10 : 8.5;
  const letter = (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
  const solid = kind === "scan";
  return (
    <g
      transform={`translate(${x} ${y})`}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      data-pin
      className="group cursor-pointer outline-none"
      style={{ opacity: dimmed ? 0.28 : 1, transition: reduced ? undefined : "opacity 250ms" }}
      onClick={onSelect}
      onKeyDown={pressKeys(onSelect)}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
    >
      <g ref={inner} style={{ transformBox: "fill-box", transformOrigin: "center" }}>
        {watched && <circle r={r + 4} fill="none" stroke="var(--s2)" strokeWidth={1.5} />}
        <circle r={r} fill={solid ? "var(--ink2)" : "var(--panel)"} stroke={solid ? "var(--panel)" : "var(--ink2)"} strokeWidth={solid ? 1.5 : 2} style={{ transition: reduced ? undefined : "r 160ms" }} />
        <text textAnchor="middle" dy="0.35em" fontSize={11} fontWeight={600} className={solid ? "fill-panel" : "fill-ink"} pointerEvents="none">
          {letter}
        </text>
        {selected && <circle r={r + 3.5} fill="none" stroke="var(--acc)" strokeWidth={2} />}
        <circle className="opacity-0 group-focus-visible:opacity-100" r={r + 6} fill="none" stroke="var(--acc-ink)" strokeWidth={2} strokeDasharray="3 2" />
      </g>
    </g>
  );
}

/**
 * A spot check on the map: a small flag beside its spot (a dot on the exact place), so a grid pin at
 * the same place stays readable. The chosen one is ringed.
 */
export function SpotMarker({ x, y, label, selected = false, onSelect }: { x: number; y: number; label: string; selected?: boolean; onSelect: () => void }) {
  const fx = 16, fy = -16;
  return (
    <g transform={`translate(${x} ${y})`} role="button" tabIndex={0} aria-label={label} aria-pressed={selected} data-pin className="group cursor-pointer outline-none" onClick={onSelect} onKeyDown={pressKeys(onSelect)}>
      <title>{label}</title>
      <path d={`M0 0L${fx} ${fy}`} stroke="var(--ink)" strokeWidth={1.5} />
      <circle r={2.5} fill="var(--ink)" style={{ stroke: "light-dark(#ffffff, #e6e8ea)" }} strokeWidth={1} />
      <rect x={fx - 6} y={fy - 6} width={12} height={12} rx={2} transform={`rotate(45 ${fx} ${fy})`} fill="var(--panel)" stroke="var(--ink)" strokeWidth={1.75} />
      <circle cx={fx} cy={fy} r={2} fill="var(--ink)" />
      {selected && <circle cx={fx} cy={fy} r={12} fill="none" stroke="var(--acc)" strokeWidth={2} />}
      <circle className="opacity-0 group-focus-visible:opacity-100" cx={fx} cy={fy} r={14} fill="none" stroke="var(--acc-ink)" strokeWidth={2} strokeDasharray="3 2" />
    </g>
  );
}

/** Where a spot is being picked: a crosshair. */
export function PickMarker({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`} aria-hidden pointerEvents="none">
      <circle r={11} fill="none" stroke="var(--acc)" strokeWidth={2} />
      <path d="M-16 0H-6M6 0H16M0 -16V-6M0 6V16" stroke="var(--acc)" strokeWidth={2} strokeLinecap="round" />
      <circle r={2.5} fill="var(--acc)" />
    </g>
  );
}
