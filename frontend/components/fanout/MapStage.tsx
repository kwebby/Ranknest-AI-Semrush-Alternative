"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Minus, Plus, Scan } from "lucide-react";
import { moveBetweenMarks } from "@/components/reports/kit";
import { FullScreenButton, FullView } from "./FullView";
import { EDGE, TOP_ROOM, fitAll, nudge, openAt, openFull, zoomBy, type Box, type MapWindow, type Size } from "./maps";

/** A card on a map. Every word in it must be MAP_TEXT (12 px), so a map never opens with smaller text than 11 px. */
export interface MapCard {
  id: string;
  box: Box;
  /** What a screen reader calls it. */
  name: string;
  /** The whole text, where the card cuts it off. */
  title?: string;
  on: boolean;
  look?: "root" | "dash";
  pick: () => void;
  children: ReactNode;
}

export interface MapLink {
  id: string;
  d: string;
  on: boolean;
  /** A lighter line, for one that matters less. */
  soft?: boolean;
}

export interface LinkMapLayout extends Size {
  cards: MapCard[];
  links: MapLink[];
  /** Cards there's nothing to pick on, such as one that stands for many things. */
  plain?: { id: string; box: Box; children: ReactNode }[];
}

/**
 * A map of cards joined by lines, bigger than its window: drag the background to move it, and use the
 * buttons (or hold ⌘ or Ctrl and scroll) to zoom. It opens at a size whose text can be read, and Fit
 * shows all of it. Once the user moves or zooms it, a change in the window's size leaves it alone.
 *
 * With the keyboard, the arrow keys move the map, and + and − zoom. Tab again goes to the cards, which
 * are one Tab stop: the arrow keys, Home and End go to every card, and one out of view is brought into view.
 *
 * `layout` gets the window's size. Wrap it in useCallback: the cards are only drawn again when it changes,
 * so dragging stays smooth.
 *
 * Full screen (./FullView) opens the same map over the whole window, laid out again for its size, with the
 * same cards: picking one there picks it on the page too. It opens whole if that's readable, or else as wide
 * as the window from its top left (maps openFull), and scrolling moves it. `note` is said under its title
 * there, such as the map's key.
 */
export function LinkMap({ label, layout, className = "h-[clamp(320px,62vh,620px)]", note, inFull = false }: { label: string; layout: (box: Size) => LinkMapLayout; className?: string; note?: ReactNode; /** This is the full-screen copy. */ inFull?: boolean }) {
  const [box, setBox] = useState<Size | null>(null);
  const [moved, setMoved] = useState<MapWindow | null>(null);
  const [fitted, setFitted] = useState(false);
  const [full, setFull] = useState(false);
  const fullButton = useRef<HTMLButtonElement | null>(null);
  const el = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; from: MapWindow } | null>(null);
  // Only full screen moves the map when scrolled: on the page, scrolling scrolls the page.
  const pans = useRef(inFull);

  const map = useMemo(() => (box ? layout(box) : null), [box, layout]);
  const cards = useMemo(() => (map ? <Cards map={map} /> : null), [map]);
  // Full screen is there to be read: it opens as wide as the window, never smaller than readable.
  const at = moved ?? (box && map ? (fitted ? fitAll(map, box) : inFull ? openFull(map, box) : openAt(map, box)) : null);
  const latest = useRef(at);
  useEffect(() => {
    latest.current = at;
  });

  const watch = useCallback((node: HTMLDivElement | null) => {
    el.current = node;
    if (!node) return;
    const measure = () => setBox((was) => (was?.width === node.clientWidth && was.height === node.clientHeight ? was : { width: node.clientWidth, height: node.clientHeight }));
    const sizes = new ResizeObserver(measure);
    sizes.observe(node);
    measure();
    // Not React's onWheel, which can't stop the page from scrolling or zooming.
    const wheel = (e: WheelEvent) => {
      const at = latest.current;
      if (!at) return;
      if (!e.ctrlKey && !e.metaKey) {
        if (!pans.current) return;
        e.preventDefault();
        setMoved({ ...at, x: at.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX), y: at.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) });
        return;
      }
      e.preventDefault();
      const r = node.getBoundingClientRect();
      setMoved(zoomBy(at, e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top));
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
    if (e.button !== 0 || !at || (e.target as HTMLElement).closest("button, a, [data-map-tools]")) return;
    drag.current = { x: e.clientX, y: e.clientY, from: at };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) setMoved({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };
  const drop = () => {
    drag.current = null;
  };
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const card = e.target as HTMLElement;
    if (!el.current || !card.matches("[data-mark]:focus-visible")) return;
    const a = el.current.getBoundingClientRect();
    const b = card.getBoundingClientRect();
    shift(nudge(b.left, b.right, a.left + EDGE, a.right - EDGE), nudge(b.top, b.bottom, a.top + TOP_ROOM, a.bottom - EDGE));
  };

  const percent = Math.round((at?.zoom ?? 1) * 100);
  return (
    <>
      <div
        ref={watch}
        role="group"
        aria-label={`${label}. Use the arrow keys to move it, and plus and minus to zoom.`}
        tabIndex={0}
        data-map-stage
        data-zoom={percent}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={drop}
        onPointerCancel={drop}
        // overflow-clip, not hidden: a card that gets the focus would scroll a hidden box, zoom buttons and all.
        className={`relative cursor-grab touch-none overflow-clip bg-sunk bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-size-[18px_18px] select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc active:cursor-grabbing ${className}`}
      >
        {at && map && (
          <div data-map-world className="absolute top-0 left-0 origin-top-left" style={{ width: map.width, height: map.height, transform: `translate(${at.x}px, ${at.y}px) scale(${at.zoom})` }}>
            {cards}
          </div>
        )}
        <div role="group" aria-label="Zoom" data-map-tools className="absolute top-2 right-2 flex cursor-default items-center gap-0.5 rounded-lg border border-line2 bg-panel p-[3px] text-xs">
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / 1.2)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <Minus aria-hidden />
          </button>
          <span className="w-11 text-center text-ink2 tabular-nums">
            <span className="sr-only">Zoom: </span>
            {percent}%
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
          {!inFull && <FullScreenButton what="the map" buttonRef={fullButton} onOpen={() => setFull(true)} />}
        </div>
      </div>
      {full && (
        <FullView title={label} note={note} opener={fullButton} onClose={() => setFull(false)}>
          <LinkMap label={label} layout={layout} className="min-h-0 flex-1" inFull />
        </FullView>
      )}
    </>
  );
}

/** How a card or a list item on a map looks. */
export const cardCls = (on: boolean, look?: MapCard["look"]): string =>
  `border text-left text-xs leading-4 text-ink cursor-pointer ${
    on ? "border-acc bg-tint inset-ring-1 inset-ring-acc" : look === "dash" ? "border-dashed border-line2 bg-sunk hover:border-ink3" : look === "root" ? "border-ink3 bg-raise hover:border-ink2" : "border-line2 bg-panel hover:border-ink3"
  }`;

function Cards({ map }: { map: LinkMapLayout }) {
  const anyOn = map.cards.some((c) => c.on);
  return (
    <div role="group" aria-label="Cards. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks}>
      <svg aria-hidden width={map.width} height={map.height} className="pointer-events-none absolute top-0 left-0 overflow-visible">
        {/* The lit lines are drawn last, over the others. */}
        {[...map.links]
          .sort((a, b) => Number(a.on) - Number(b.on) || Number(!a.soft) - Number(!b.soft))
          .map((l) => (
            <path key={l.id} d={l.d} fill="none" stroke={l.on ? "var(--acc)" : l.soft ? "var(--line)" : "var(--line2)"} strokeWidth={l.on ? 2 : l.soft ? 1 : 1.5} />
          ))}
      </svg>
      {map.plain?.map((c) => (
        <div key={c.id} className="absolute flex items-center rounded-md border border-dashed border-line2 bg-sunk px-2.5 text-xs leading-4 text-ink" style={{ left: c.box.x, top: c.box.y, width: c.box.width, height: c.box.height }}>
          {c.children}
        </div>
      ))}
      {map.cards.map((c, i) => (
        <button
          key={c.id}
          type="button"
          data-mark
          tabIndex={c.on || (!anyOn && i === 0) ? 0 : -1}
          aria-pressed={c.on}
          aria-label={c.name}
          title={c.title ?? c.name}
          onClick={c.pick}
          className={`absolute flex items-center gap-2 rounded-md px-2.5 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc ${cardCls(c.on, c.look)}`}
          style={{ left: c.box.x, top: c.box.y, width: c.box.width, height: c.box.height }}
        >
          {c.children}
        </button>
      ))}
    </div>
  );
}
