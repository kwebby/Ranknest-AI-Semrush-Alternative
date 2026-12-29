"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, GalleryHorizontalEnd, Maximize, Minus, PanelsTopLeft, Plus, SquarePen, Table2 } from "lucide-react";
import type { PageView } from "@/components/v2/PageTools";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { isOutdated } from "@/lib/carousels/made-from";
import type { PresetStyle } from "@/lib/carousels/preset-style";
import type { CarouselRatio, SlideRole } from "@/lib/carousels/types";
import type { EditorDoc, EditorSlide } from "@/lib/carousels/useCarousels";
import { DOTS, FOCUS, frame, ownPicture } from "./parts";
import { SlideFrame } from "./SlideFrame";

/**
 * The editor's other views: every slide on a canvas, side by side as people swipe, and the whole script
 * in a table. They draw the same slides as the editor. Opening one, or picking a slide in one, only
 * changes what's on screen. Nothing here paints.
 */

export const EDITOR_VIEWS = ["editor", "canvas", "swipe", "script"] as const;
export type EditorView = (typeof EDITOR_VIEWS)[number];

export const EDITOR_VIEW_LIST: PageView<EditorView>[] = [
  { value: "editor", label: "Editor", icon: SquarePen },
  { value: "canvas", label: "Canvas", icon: PanelsTopLeft },
  { value: "swipe", label: "Swipe", icon: GalleryHorizontalEnd },
  { value: "script", label: "Script", icon: Table2 },
];

export const ROLE_LABEL: Record<SlideRole, string> = { hook: "Hook", body: "Slide", cta: "CTA" };

/** Width over height. */
export const RATIO: Record<CarouselRatio, number> = { "4:5": 4 / 5, "1:1": 1, "9:16": 9 / 16 };

export function slideState(slide: EditorSlide, painting: boolean): { tone: StatusTone; word: string } {
  if (painting) return { tone: "mid", word: "Painting…" };
  if (slide.status === "error") return { tone: "bad", word: "Failed" };
  if (isOutdated(slide)) return { tone: "mid", word: "Image has older text" };
  return ownPicture(slide.imageUrl) ? { tone: "ok", word: "Image ready" } : { tone: "off", word: "Draft copy" };
}

export const slideName = (slide: EditorSlide, i: number, painting: boolean) =>
  `Slide ${i + 1}, ${slide.headline.trim() || "no headline yet"}, ${slideState(slide, painting).word}`;

interface ViewProps {
  doc: EditorDoc;
  style: PresetStyle;
  active: number;
  /** Whether this slide is being painted, here or somewhere else. */
  isPainting: (slide: EditorSlide, index: number) => boolean;
  onPick: (index: number) => void;
  onAdd: () => void;
  /** Slides are being painted, so their order must not change. */
  busy: boolean;
}

/* ── canvas ── */

const SLIDE_W = 188;
const GAP_X = 40;
const GAP_Y = 56;
const LABEL_H = 22;
const STATE_H = 26;
const PER_ROW = 4;

/** All the slides in order, four to a row. Drag or scroll to move around. Hold ⌘ or Ctrl and scroll to zoom. */
export function CanvasView({ doc, style, active, isPainting, onPick, onAdd, busy }: ViewProps) {
  const slideH = Math.round(SLIDE_W / RATIO[doc.ratio]);
  const rowH = LABEL_H + slideH + STATE_H + GAP_Y;
  const at = (i: number) => ({ left: (i % PER_ROW) * (SLIDE_W + GAP_X), top: Math.floor(i / PER_ROW) * rowH });
  const n = doc.slides.length;
  const width = PER_ROW * SLIDE_W + (PER_ROW - 1) * GAP_X;
  const height = (Math.floor(n / PER_ROW) + 1) * rowH - GAP_Y;
  return (
    <Board width={width} height={height} label={`Canvas with ${n} slides in order`}>
      <svg aria-hidden width={width} height={height} className="pointer-events-none absolute inset-0 text-ink3">
        {doc.slides.slice(1).map((s, i) =>
          i % PER_ROW === PER_ROW - 1 ? null : (
            <path
              key={s.id}
              d={`M${at(i).left + SLIDE_W + 10} ${at(i).top + LABEL_H + slideH / 2}h${GAP_X - 20}m-6 -5l6 5l-6 5`}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ),
        )}
      </svg>
      {doc.slides.map((s, i) => {
        const on = i === active;
        const painting = isPainting(s, i);
        const state = slideState(s, painting);
        return (
          <div key={s.id} className="absolute flex flex-col" style={{ ...at(i), width: SLIDE_W }}>
            <span className={`text-[11px] leading-[22px] ${on ? "text-acc-ink" : "text-ink3"}`}>
              {i + 1} {ROLE_LABEL[s.role]}
            </span>
            <button
              type="button"
              data-board-item
              aria-pressed={on}
              aria-label={slideName(s, i, painting)}
              onClick={() => onPick(i)}
              className={`block cursor-pointer text-left ${FOCUS} ${frame(on)}`}
            >
              <SlideFrame slide={s} style={style} ratio={doc.ratio} credit={doc.credit} brandColors={doc.brand.colors ?? []} />
            </button>
            <StatusMark tone={state.tone} className="pt-1.5 text-[11px] text-ink2">
              {state.word}
            </StatusMark>
          </div>
        );
      })}
      <button
        type="button"
        data-board-item
        onClick={onAdd}
        disabled={busy}
        className="rn-btn absolute border-dashed bg-panel"
        style={{ left: at(n).left, top: at(n).top + LABEL_H, width: SLIDE_W, height: slideH }}
      >
        <Plus aria-hidden /> Add slide
      </button>
    </Board>
  );
}

/**
 * A board you can drag, scroll and zoom. It's an ordinary scrolling box, so the keyboard and a focused
 * item move it too, and nothing in it is out of reach.
 */
function Board({ width, height, label, children }: { width: number; height: number; label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const PAD = 24;
  /** Under the slides, so the zoom buttons never cover the last row. */
  const FOOT = 64;

  const fit = () => {
    const el = box.current;
    if (!el || !el.clientWidth) return;
    setZoom(Math.max(0.3, Math.min(1, (el.clientWidth - PAD * 2) / width, (el.clientHeight - PAD - FOOT) / height)));
    el.scrollTo(0, 0);
  };
  // It opens showing every slide, when they can still be read at that size. If not, it shows the full width.
  useEffect(() => {
    const el = box.current;
    if (!el?.clientWidth) return;
    const across = Math.min(1, (el.clientWidth - PAD * 2) / width);
    const whole = Math.min(across, (el.clientHeight - PAD - FOOT) / height);
    setZoom(Math.max(0.5, whole >= 0.75 ? whole : across));
  }, [width, height]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((k) => Math.max(0.3, Math.min(1.5, k * (e.deltaY < 0 ? 1.1 : 0.9))));
    };
    // React adds wheel listeners that can't stop the browser's own zoom.
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-board-item]")) return;
    const el = e.currentTarget;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (from) e.currentTarget.scrollTo(from.left - (e.clientX - from.x), from.top - (e.clientY - from.y));
  };
  const up = () => {
    drag.current = null;
  };

  const world: CSSProperties = { width, height, transform: `scale(${zoom})`, transformOrigin: "0 0" };
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div
        ref={box}
        role="region"
        aria-label={label}
        tabIndex={0}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className={`min-h-0 min-w-0 flex-1 cursor-grab overflow-auto rounded-lg border border-line active:cursor-grabbing ${DOTS} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc`}
      >
        <div className="mx-auto box-content" style={{ width: width * zoom, height: height * zoom, padding: PAD, paddingBottom: FOOT }}>
          <div className="relative" style={world}>
            {children}
          </div>
        </div>
      </div>
      <div role="group" aria-label="Zoom" className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-lg border border-line2 bg-panel p-0.5 text-xs">
        <button type="button" onClick={() => setZoom((k) => Math.max(0.3, k - 0.1))} aria-label="Zoom out" title="Zoom out" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Minus aria-hidden />
        </button>
        <span aria-live="polite" className="w-10 text-center text-ink2 tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
        <button type="button" onClick={() => setZoom((k) => Math.min(1.5, k + 0.1))} aria-label="Zoom in" title="Zoom in" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Plus aria-hidden />
        </button>
        <button type="button" onClick={fit} aria-label="Show every slide" title="Show every slide" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <Maximize aria-hidden />
        </button>
      </div>
    </div>
  );
}

/* ── swipe ── */

/** The slides edge to edge, as they look while someone swipes. */
export function SwipeView({ doc, style, active, isPainting, onPick }: ViewProps) {
  const n = doc.slides.length;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = strip.current;
    const el = box?.children[active] as HTMLElement | undefined;
    if (!box || !el) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.parentElement?.scrollTo({ left: el.offsetLeft + el.offsetWidth / 2 - box.parentElement.clientWidth / 2, behavior: calm ? "auto" : "smooth" });
  }, [active]);
  return (
    <section aria-labelledby="swipe-title" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <h2 id="swipe-title" className="font-semibold text-ink">
          As people swipe
        </h2>
        <div className="flex items-center gap-2">
          <button type="button" disabled={active === 0} onClick={() => onPick(active - 1)} className="rn-btn rn-btn-sm">
            <ChevronLeft aria-hidden /> Previous
          </button>
          <span aria-live="polite" className="text-ink2 tabular-nums">
            {active + 1} of {n}
          </span>
          <button type="button" disabled={active === n - 1} onClick={() => onPick(active + 1)} className="rn-btn rn-btn-sm">
            Next <ChevronRight aria-hidden />
          </button>
        </div>
      </div>
      <div className={`relative min-h-0 flex-1 overflow-x-auto overflow-y-hidden ${DOTS}`}>
        <div ref={strip} className="flex h-full w-max items-center p-4">
          {doc.slides.map((s, i) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={i === active}
              aria-label={slideName(s, i, isPainting(s, i))}
              onClick={() => onPick(i)}
              className={`relative block h-full max-h-[460px] min-h-40 shrink-0 cursor-pointer text-left focus-visible:z-10 ${FOCUS} ${i === active ? "z-[1] outline-2 outline-acc" : "opacity-70 hover:opacity-100"}`}
              style={{ aspectRatio: RATIO[doc.ratio] }}
            >
              <SlideFrame slide={s} style={style} ratio={doc.ratio} credit={doc.credit} brandColors={doc.brand.colors ?? []} className="h-full w-full" />
            </button>
          ))}
        </div>
      </div>
      <div role="group" aria-label="Jump to a slide" className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-line px-4 py-2">
        {doc.slides.map((s, i) => (
          <button key={s.id} type="button" aria-pressed={i === active} onClick={() => onPick(i)} className={`rn-chip shrink-0 ${FOCUS}`}>
            {i + 1}. {ROLE_LABEL[s.role]}
          </button>
        ))}
      </div>
    </section>
  );
}

/* ── script ── */

/** Every slide's words in one table, to read and edit together. */
export function ScriptView({ doc, active, isPainting, onPick, onAdd, busy, onUpdate }: ViewProps & { onUpdate: (index: number, patch: Partial<EditorSlide>) => void }) {
  return (
    <section aria-label="Script" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="min-h-0 overflow-auto rounded-lg border border-line bg-panel">
        <table className="rn-tbl min-w-[780px]">
          <thead className="sticky top-0 z-[1]">
            <tr>
              <th scope="col">Slide</th>
              <th scope="col">Headline</th>
              <th scope="col">Body</th>
              <th scope="col">Visual direction</th>
              <th scope="col">Image</th>
            </tr>
          </thead>
          <tbody>
            {doc.slides.map((s, i) => {
              const state = slideState(s, isPainting(s, i));
              const box = (key: "headline" | "body" | "visual", label: string) => (
                <textarea
                  rows={2}
                  aria-label={`${label}, slide ${i + 1}`}
                  value={s[key]}
                  onFocus={() => onPick(i)}
                  onChange={(e) => onUpdate(i, { [key]: e.target.value })}
                  className="rn-in resize-y"
                />
              );
              return (
                <tr key={s.id} className={i === active ? "[&>td]:!bg-tint" : undefined}>
                  <td className="w-px">
                    <button
                      type="button"
                      aria-pressed={i === active}
                      onClick={() => onPick(i)}
                      className={`cursor-pointer rounded-sm py-1 font-medium whitespace-nowrap hover:text-acc-ink ${FOCUS}`}
                    >
                      {i + 1}. {ROLE_LABEL[s.role]}
                    </button>
                  </td>
                  <td className="w-[27%]">{box("headline", "Headline")}</td>
                  <td className="w-[34%]">{box("body", "Body")}</td>
                  <td>{box("visual", "Visual direction")}</td>
                  <td className="w-px">
                    <StatusMark tone={state.tone}>{state.word}</StatusMark>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="shrink-0">
        <button type="button" onClick={onAdd} disabled={busy} className="rn-btn">
          <Plus aria-hidden /> Add slide
        </button>
      </div>
    </section>
  );
}
