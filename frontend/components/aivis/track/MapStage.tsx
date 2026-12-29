"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Minus, Plus, Scan } from "lucide-react";
import { EDGE, TOP_ROOM, fitAll, openAt, zoomBy, type MapWindow, type Size } from "./pagesMap";

/**
 * A map bigger than its window: drag the background to move it, and use the buttons (or hold ⌘ or
 * Ctrl and scroll) to zoom. With the keyboard, the arrow keys move it, + and − zoom, and a box that
 * gets the focus is brought into view. It opens at full size, so its text can be read, and Fit shows
 * all of it. Once the user moves or zooms, a change in the window's size leaves the view alone.
 */
export function MapStage({ label, map, children, className = "" }: { label: string; map: (box: Size) => Size; children: (size: Size, box: Size) => ReactNode; className?: string }) {
  const [box, setBox] = useState<Size | null>(null);
  const [moved, setMoved] = useState<MapWindow | null>(null);
  const [fitted, setFitted] = useState(false);
  const el = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; from: MapWindow } | null>(null);

  const size = box ? map(box) : null;
  const at = moved ?? (box && size ? (fitted ? fitAll(size, box) : openAt(size, box)) : null);
  const latest = useRef(at);
  useEffect(() => {
    latest.current = at;
  });

  const watch = useCallback((node: HTMLDivElement | null) => {
    el.current = node;
    if (!node) return;
    const measure = () => setBox({ width: node.clientWidth, height: node.clientHeight });
    const sizes = new ResizeObserver(measure);
    sizes.observe(node);
    measure();
    // Not React's onWheel, which can't stop the page from scrolling or zooming.
    const wheel = (e: WheelEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || !latest.current) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      setMoved(zoomBy(latest.current, e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      sizes.disconnect();
      node.removeEventListener("wheel", wheel);
    };
  }, []);

  const zoom = (factor: number) => {
    if (at && box) setMoved(zoomBy(at, factor, box.width / 2, box.height / 2));
  };
  const shift = (dx: number, dy: number) => {
    if (at && (dx || dy)) setMoved({ ...at, x: at.x + dx, y: at.y + dy });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (step) shift(step[0], step[1]);
    else if (e.key === "+" || e.key === "=") zoom(1.2);
    else if (e.key === "-") zoom(1 / 1.2);
    else return;
    e.preventDefault();
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !at || (e.target as HTMLElement).closest("button, a")) return;
    drag.current = { x: e.clientX, y: e.clientY, from: at };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) setMoved({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const node = e.target as HTMLElement;
    if (!el.current || !node.matches("[data-mark]:focus-visible")) return;
    const a = el.current.getBoundingClientRect();
    const b = node.getBoundingClientRect();
    const by = (from: number, to: number, low: number, high: number) => (from < low ? low - from : to > high ? Math.max(low - from, high - to) : 0);
    shift(by(b.left, b.right, a.left + EDGE, a.right - EDGE), by(b.top, b.bottom, a.top + TOP_ROOM, a.bottom - EDGE));
  };

  return (
    <div
      ref={watch}
      role="group"
      aria-label={`${label}. Use the arrow keys to move it, and plus and minus to zoom.`}
      tabIndex={0}
      data-map-stage
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      className={`relative cursor-grab touch-none overflow-clip bg-sunk bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-size-[18px_18px] select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc active:cursor-grabbing ${className}`}
    >
      {at && size && box && (
        <div className="absolute top-0 left-0 origin-top-left" style={{ width: size.width, height: size.height, transform: `translate(${at.x}px, ${at.y}px) scale(${at.zoom})` }}>
          {children(size, box)}
        </div>
      )}
      <div role="group" aria-label="Zoom" className="absolute top-2 right-2 flex items-center gap-0.5 rounded-lg border border-line2 bg-panel p-[3px] text-xs">
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / 1.2)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Minus aria-hidden />
        </button>
        <span className="w-11 text-center text-ink2 tabular-nums" aria-label={`Zoom: ${Math.round((at?.zoom ?? 1) * 100)}%`}>
          {Math.round((at?.zoom ?? 1) * 100)}%
        </span>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.2)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Plus aria-hidden />
        </button>
        <button
          type="button"
          title="Show the whole map"
          onClick={() => {
            setFitted(true);
            setMoved(null);
          }}
          className="rn-btn rn-btn-quiet rn-btn-sm"
        >
          <Scan aria-hidden /> Fit
        </button>
      </div>
    </div>
  );
}
