"use client";

/**
 * The Local section's map, in SVG with no map library and nothing loaded from another site. Under the
 * pins: Google Maps tiles through the app (/api/local/tile, the user's own key) when they're
 * available, otherwise streets, parks and water we draw from /api/local/streets (OpenStreetMap).
 *
 * Drag the background to move it; zoom with the buttons, ⌘/Ctrl + scroll, or + and −; Fit shows the
 * whole area again. With the keyboard: arrow keys move the map when it has the focus, Tab reaches each
 * pin, and the arrow keys go from a pin to the nearest pin that way. A pin that gets the focus is
 * brought into view.
 *
 * Layers are given as functions of the map (`children` for SVG in screen pixels, `overlay` for HTML such
 * as a card anchored to a pin), so pins keep their size at every zoom.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Minus, Plus, Scan } from "lucide-react";
import type { StreetLayer } from "@/lib/local/streets";
import { useReducedMotion } from "./motion";
import { useStreets } from "./useStreets";
import { attributionOf, tilesFor, useCopyright, useTileTheme, useTiles } from "./tiles";
import { fitPoints, fitView, mercX, mercY, panBy, pxPerKm, scaleBar, secOf, toLatLng, toScreen, zoomAt, type Box, type Span, type View } from "./projection";

/** Room kept clear at the top for the map's own controls when it's fitted. */
const CONTROLS = 40;
/** Kept clear at the bottom when fitting: the scale bar over Google's logo (18px + its 5px and 10px clear space). */
const BOTTOM = 58;

export interface MapApi {
  box: Box;
  view: View;
  /** Screen pixels of a place. */
  at: (lat: number, lng: number) => [number, number];
  /** Pixels per ground kilometre at the centre. */
  pxPerKm: number;
  reduced: boolean;
}

const EDGE = 28;

/**
 * Roads by class (0 biggest … 4 smallest). Streets recede in both themes: thin lines in the line and
 * ink tokens at low opacity, big roads a little stronger, so pins and their labels are the strongest
 * thing on the map. Width is in screen pixels at about 120 px per km.
 */
const ROAD_STYLE: readonly { stroke: string; opacity: number; width: number }[] = [
  { stroke: "var(--ink3)", opacity: 0.42, width: 2.4 },
  { stroke: "var(--ink3)", opacity: 0.32, width: 2 },
  { stroke: "var(--line2)", opacity: 0.95, width: 1.5 },
  { stroke: "var(--line2)", opacity: 0.7, width: 1.1 },
  { stroke: "var(--line2)", opacity: 0.45, width: 0.8 },
];
const WATER = "color-mix(in srgb, var(--s1) 13%, var(--sunk))";
const RIVER = "color-mix(in srgb, var(--s1) 24%, var(--sunk))";
const PARK = "color-mix(in srgb, var(--acc) 8%, var(--sunk))";

const Streets = memo(function Streets({ layer, ox, oy, pxKm }: { layer: StreetLayer; ox: number; oy: number; pxKm: number }) {
  const paths = useMemo(() => {
    const d = (p: number[], close = false) => {
      let s = "";
      for (let i = 0; i < p.length; i += 2) s += `${i ? "L" : "M"}${(mercX(p[i + 1]) - ox).toFixed(1)} ${(oy - mercY(p[i])).toFixed(1)}`;
      return close ? `${s}Z` : s;
    };
    const roads: string[] = ["", "", "", "", ""];
    for (const r of layer.roads) roads[r.c] += d(r.p);
    return {
      roads,
      parks: layer.parks.map((p) => d(p.p, true)).join(""),
      water: layer.water.filter((w) => !w.line).map((w) => d(w.p, true)).join(""),
      rivers: layer.water.filter((w) => w.line).map((w) => d(w.p)).join(""),
    };
  }, [layer, ox, oy]);
  const grow = Math.min(1.8, Math.max(0.7, pxKm / 120));
  // Zoomed far out, the small streets fade further.
  const faint = pxKm < 55;
  return (
    <>
      {paths.parks && <path d={paths.parks} fill={PARK} stroke="none" />}
      {paths.water && <path d={paths.water} fill={WATER} stroke="none" />}
      {paths.rivers && <path d={paths.rivers} fill="none" stroke={RIVER} strokeWidth={2 * grow} vectorEffect="non-scaling-stroke" strokeLinecap="round" />}
      {[4, 3, 2, 1, 0].map((c) =>
        paths.roads[c] ? (
          <path
            key={c}
            d={paths.roads[c]}
            fill="none"
            stroke={ROAD_STYLE[c].stroke}
            strokeOpacity={ROAD_STYLE[c].opacity * (faint && c >= 3 ? 0.6 : 1)}
            strokeWidth={ROAD_STYLE[c].width * grow}
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null,
      )}
    </>
  );
});

/** Moves focus from a pin to the nearest pin in an arrow's direction. */
function nextPin(from: Element, all: Element[], key: string): HTMLElement | null {
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best: Element | null = null, bestScore = Infinity;
  for (const el of all) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    const dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay;
    const [along, across] = key === "ArrowRight" ? [dx, dy] : key === "ArrowLeft" ? [-dx, dy] : key === "ArrowDown" ? [dy, dx] : [-dy, dx];
    if (along < 4 || Math.abs(across) > along * 1.5) continue;
    const score = along + Math.abs(across) * 2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best as HTMLElement | null;
}

export function LocalMap({
  label,
  center,
  spanKm,
  streets: given,
  view: controlled,
  onView,
  fitKey = "",
  fitTo = null,
  rings = [],
  corner,
  children,
  overlay,
  onBackground,
  crosshair = false,
  className = "",
}: {
  label: string;
  center: { lat: number; lng: number };
  /** Fit shows this far from the centre (km): the same each way, or east–west and north–south. */
  spanKm: Span;
  /** Leave out to fetch the streets for the map's own shape (a wide map shows more east and west). */
  streets?: StreetLayer | null;
  /** Controlled view (two maps side by side share one); null is "fitted". Leave out for the map's own. */
  view?: View | null;
  onView?: (view: View | null) => void;
  /** Places Fit shows (their bounding box); when there are none, `spanKm` around the centre. */
  fitTo?: readonly { lat: number; lng: number }[] | null;
  /** A new value fits the map again. */
  fitKey?: string;
  /** Dashed distance rings around the centre, in km. */
  rings?: number[];
  /** Controls at the top left (layer switches and the like). */
  corner?: ReactNode;
  children?: (map: MapApi) => ReactNode;
  overlay?: (map: MapApi) => ReactNode;
  /** A click on the map itself (not a drag, a pin or a card), with the place clicked. */
  onBackground?: (at: { lat: number; lng: number }) => void;
  /** Picking a place: a crosshair instead of the hand. */
  crosshair?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [box, setBox] = useState<Box | null>(null);
  const [own, setOwn] = useState<View | null>(null);
  const el = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; from: View; moved: boolean } | null>(null);

  const spanKey = typeof spanKm === "number" ? spanKm : `${spanKm.x},${spanKm.y}`;
  const fitToKey = fitTo?.length ? fitTo.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(";") : "";
  const fit = useMemo(
    () => (box ? ((fitTo?.length ? fitPoints(fitTo, box, 28, CONTROLS, 1.5, BOTTOM) : null) ?? fitView(center, spanKm, box, 24, CONTROLS, BOTTOM)) : null),
    // The keys stand for the places and spans, which may be new objects each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [box, center.lat, center.lng, spanKey, fitToKey],
  );
  // The street map (a square around the centre) covers everything the fitted view shows.
  const seenKm =
    box && fit
      ? ((Math.max(Math.abs(fit.cx - mercX(center.lng)) + box.width / 2 / fit.k, Math.abs(fit.cy - mercY(center.lat)) + box.height / 2 / fit.k) / (1000 * secOf(center.lat))) * 1.05)
      : 0;
  // Google Maps tiles when the user's key allows them (/api/local/tile); otherwise our own
  // streets. Streets are only asked for once it's known tiles won't show.
  const tileStatus = useTiles();
  const theme = useTileTheme();
  const tilesOn = !!tileStatus?.available;
  const fetched = useStreets(given === undefined && box && tileStatus !== null && !tilesOn ? center.lat : null, center.lng, seenKm);
  const streets = tilesOn ? null : given === undefined ? fetched : given;
  const isControlled = controlled !== undefined;
  const view = (isControlled ? controlled : own) ?? fit;
  const setView = useCallback(
    (v: View | null) => {
      if (onView) onView(v);
      if (!isControlled) setOwn(v);
    },
    [onView, isControlled],
  );

  // A new area (another scan size, another business) is shown whole.
  const lastFit = useRef(fitKey);
  useEffect(() => {
    if (lastFit.current === fitKey) return;
    lastFit.current = fitKey;
    setView(null);
  }, [fitKey, setView]);

  const latest = useRef({ view, box, fit, setView });
  useEffect(() => {
    latest.current = { view, box, fit, setView };
  });

  const watch = useCallback((node: HTMLDivElement | null) => {
    el.current = node;
    if (!node) return;
    const measure = () => setBox((b) => (b && b.width === node.clientWidth && b.height === node.clientHeight ? b : { width: node.clientWidth, height: node.clientHeight }));
    const sizes = new ResizeObserver(measure);
    sizes.observe(node);
    measure();
    // Not React's onWheel, which can't stop the page from scrolling or zooming.
    const wheel = (e: WheelEvent) => {
      const { view: v, box: b, fit: f, setView: set } = latest.current;
      if ((!e.ctrlKey && !e.metaKey) || !v || !b || !f) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      set(zoomAt(v, b, e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top, f));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      sizes.disconnect();
      node.removeEventListener("wheel", wheel);
    };
  }, []);

  const zoom = (factor: number) => {
    if (view && box && fit) setView(zoomAt(view, box, factor, box.width / 2, box.height / 2, fit));
  };
  const shift = (dx: number, dy: number) => {
    if (view && (dx || dy)) setView(panBy(view, dx, dy));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    if (target !== e.currentTarget) {
      if (target.matches("[data-pin]") && e.key.startsWith("Arrow") && el.current) {
        const to = nextPin(target, [...el.current.querySelectorAll("[data-pin]")], e.key);
        if (to) to.focus();
        e.preventDefault();
      }
      return;
    }
    const step = ({ ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] } as Record<string, [number, number]>)[e.key];
    if (step) shift(step[0], step[1]);
    else if (e.key === "+" || e.key === "=") zoom(1.25);
    else if (e.key === "-" || e.key === "_") zoom(1 / 1.25);
    else return;
    e.preventDefault();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !view || (e.target as HTMLElement).closest("button, a, input, select, label, [data-pin], [data-map-card]")) return;
    drag.current = { x: e.clientX, y: e.clientY, from: view, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setView(panBy(d.from, dx, dy));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !onBackground || !view || !box || !el.current) return;
    const r = el.current.getBoundingClientRect();
    onBackground(toLatLng(view, box, e.clientX - r.left, e.clientY - r.top));
  };
  const onFocus = (e: React.FocusEvent<HTMLDivElement>) => {
    const node = e.target as Element;
    if (!el.current || !node.matches("[data-pin]:focus-visible")) return;
    const a = el.current.getBoundingClientRect(), b = node.getBoundingClientRect();
    const by = (from: number, to: number, low: number, high: number) => (from < low ? low - from : to > high ? high - to : 0);
    shift(by(b.left, b.right, a.left + EDGE, a.right - EDGE), by(b.top, b.bottom, a.top + EDGE + 36, a.bottom - EDGE));
  };

  const api: MapApi | null = useMemo(
    () => (view && box && box.width > 0 && box.height > 0 ? { box, view, at: (lat: number, lng: number) => toScreen(view, box, lat, lng), pxPerKm: pxPerKm(view, center.lat), reduced } : null),
    [view, box, center.lat, reduced],
  );
  const copyright = useCopyright(api, theme, tilesOn);
  const ox = mercX(center.lng), oy = mercY(center.lat);
  const bar = api ? scaleBar(api.pxPerKm) : null;
  const zoomPct = view && fit ? Math.round((view.k / fit.k) * 100) : 100;

  return (
    <div
      ref={watch}
      role="group"
      aria-label={`${label}. Use the arrow keys to move the map, plus and minus to zoom, and Tab to reach the pins.`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      className={`relative touch-none overflow-clip bg-sunk select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${crosshair ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"} ${className}`}
    >
      {api && (
        <svg width={api.box.width} height={api.box.height} className="absolute inset-0 block">
          {tilesOn &&
            api &&
            tilesFor(api.view, api.box, { theme, maxZoom: tileStatus?.maxZoom }).tiles.map((t) =>
              t.src ? <image key={t.key} href={t.src} x={t.left} y={t.top} width={t.width} height={t.height} preserveAspectRatio="none" aria-hidden /> : null,
            )}
          {streets && streets.source === "osm" && (
            <g transform={`translate(${api.box.width / 2 + (ox - api.view.cx) * api.view.k} ${api.box.height / 2 + (api.view.cy - oy) * api.view.k}) scale(${api.view.k})`} aria-hidden>
              <Streets layer={streets} ox={ox} oy={oy} pxKm={api.pxPerKm} />
            </g>
          )}
          <g aria-hidden>
            {rings.map((km) => {
              const [cx, cy] = api.at(center.lat, center.lng);
              const r = km * api.pxPerKm;
              return (
                <g key={km}>
                  <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--line2)" strokeWidth={1} strokeDasharray="4 5" />
                  {/* On the north-east diagonal, between a square grid's pins. */}
                  <text x={cx + r * 0.71 + 4} y={cy - r * 0.71 - 4} textAnchor="start" fontSize={11} fill="var(--ink3)" stroke="var(--sunk)" strokeWidth={3} paintOrder="stroke" className="tabular-nums">
                    {km < 1 ? `${Math.round(km * 1000)} m` : `${km} km`}
                  </text>
                </g>
              );
            })}
          </g>
          {children?.(api)}
        </svg>
      )}
      {api && overlay && <div className="pointer-events-none absolute inset-0">{overlay(api)}</div>}

      {corner && <div className="absolute top-2 left-2 flex max-w-[calc(100%-200px)] flex-wrap items-center gap-1.5">{corner}</div>}
      <div role="group" aria-label="Zoom" className="absolute top-2 right-2 flex items-center gap-0.5 rounded-lg border border-line2 bg-panel p-[3px] text-xs">
        <button type="button" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoom(1 / 1.25)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Minus aria-hidden />
        </button>
        <span className="w-11 text-center text-ink2 tabular-nums" aria-live="polite" aria-label={`Zoom ${zoomPct}%`}>
          {zoomPct}%
        </span>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoom(1.25)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Plus aria-hidden />
        </button>
        <button type="button" title="Show the whole area" onClick={() => setView(null)} className="rn-btn rn-btn-quiet rn-btn-sm">
          <Scan aria-hidden /> Fit
        </button>
      </div>
      {/* Google's own logo (from its attribution assets, shipped with the app), bottom left while its tiles show:
          18px tall (Google allows 16–19), with its clear space (10px left and top, 5px below) kept free. The
          outlined version, as Google asks on a busy map; light outline on the light map, dark on the dark one. */}
      {tilesOn && (
        <img
          src={theme === "dark" ? "/brand-icons/google-maps-logo-dark-outline.svg" : "/brand-icons/google-maps-logo-light-outline.svg"}
          alt="Google Maps"
          width={86}
          height={18}
          className="pointer-events-none absolute bottom-[5px] left-[10px] z-[1] h-[18px] w-auto select-none"
          draggable={false}
        />
      )}
      {bar && (
        <div className={`pointer-events-none absolute left-2 flex flex-col items-start gap-0.5 rounded-md bg-panel/85 px-1.5 py-1 text-[11px] leading-3 text-ink2 tabular-nums ${tilesOn ? "bottom-[33px]" : "bottom-2"}`} aria-hidden>
          {bar.label}
          <span className="block h-1 border-x border-b border-ink2" style={{ width: bar.px }} />
        </div>
      )}
      {/* Bottom right, above pins and cards: Google's attribution while its tiles show, OSM's only while our streets do. */}
      <div className="absolute right-2 bottom-2 z-[1] max-w-[calc(100%-140px)] truncate rounded-md bg-panel/85 px-1.5 py-0.5 text-[11px] text-ink2" title={tilesOn ? attributionOf(copyright) : (streets?.note ?? tileStatus?.reason)} aria-label={tilesOn ? attributionOf(copyright) : undefined}>
        {tilesOn ? (copyright ?? "Map data: Google") : streets?.source === "osm" ? streets.attribution : streets ? "No street map" : "Loading the map…"}
      </div>
    </div>
  );
}
