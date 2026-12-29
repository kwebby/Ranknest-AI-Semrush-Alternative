"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { templateStyle } from "@/lib/carousels/preset-style";
import { builtInSlides } from "@/lib/carousels/templates";
import type { CarouselTemplate } from "@/lib/carousels/types";
import { FOCUS, Picture, frame, ownPicture, plural } from "./parts";

/**
 * One style in "Choose a style". Point at it, or focus it, and it plays its other slides, one every
 * 750 ms, so you can judge it without opening anything. With reduced motion, it stays on its cover.
 *
 * A template you added has its slides in the data folder, so they're asked for once and kept here: a search
 * redraws every tile, and a template's slides never change.
 */

const SLIDE_CACHE = new Map<string, string[]>();
const knownSlides = (r: CarouselTemplate) => builtInSlides(r.id) ?? SLIDE_CACHE.get(r.id);

async function readSlides(r: CarouselTemplate): Promise<string[]> {
  const known = knownSlides(r);
  if (known) return known;
  const json = (await fetch(`/api/carousels/templates/${encodeURIComponent(r.id)}`).then((res) => res.json())) as { slides?: string[] } | null;
  const next = json?.slides?.length ? json.slides : r.cover ? [r.cover] : [];
  SLIDE_CACHE.set(r.id, next);
  return next;
}

/** Every slide of a style. For one you added, just its cover until `on`, and until its slides are read. */
function useSlides(r: CarouselTemplate, on: boolean): string[] {
  const [slides, setSlides] = useState<string[]>(() => knownSlides(r) ?? (r.cover ? [r.cover] : []));
  useEffect(() => {
    if (!on) return;
    let live = true;
    readSlides(r)
      .then((next) => {
        if (live) setSlides(next);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // A style's slides depend only on its id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.id, on]);
  return slides;
}

interface CardProps {
  r: CarouselTemplate;
  active: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDelete?: () => void;
}

const about = (r: CarouselTemplate, active: boolean) =>
  [r.name, r.hook, plural(r.slides, "slide"), r.custom ? "yours" : "", active ? "selected" : ""].filter(Boolean).join(", ");

export function TemplateCard({ r, active, onSelect, onOpen, onDelete }: CardProps) {
  const [playing, setPlaying] = useState(false);
  const [tick, setTick] = useState(0);
  const slides = useSlides(r, playing);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);

  const play = () => {
    stop();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setPlaying(true);
    timer.current = setInterval(() => {
      if (!document.hidden) setTick((t) => t + 1);
    }, 750);
  };
  const rest = () => {
    stop();
    setPlaying(false);
    setTick(0);
  };

  const at = playing && slides.length ? tick % slides.length : 0;
  const src = ownPicture(playing ? slides[at] : (r.cover ?? slides[0]));
  const badge = playing && slides.length > 1 ? `${at + 1}/${slides.length}` : r.custom ? "Yours" : active ? "Selected" : "";

  return (
    <div className="relative">
      <button
        type="button"
        onClick={onSelect}
        onDoubleClick={onOpen}
        onMouseEnter={play}
        onMouseLeave={rest}
        onFocus={play}
        onBlur={rest}
        aria-pressed={active}
        aria-label={about(r, active)}
        title={[r.name, r.hook].filter(Boolean).join(": ")}
        className={`flex w-full cursor-pointer flex-col gap-2 rounded-sm text-left text-xs ${FOCUS}`}
      >
        <span className={`relative block w-full ${frame(active)}`}>
          <Picture src={src} className="block aspect-[4/5] w-full object-cover" stand={<Flat r={r} />} />
          {badge && <span className="absolute top-1.5 left-1.5 rounded bg-panel px-1.5 text-[11px] leading-[18px] text-ink tabular-nums">{badge}</span>}
        </span>
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate ${active ? "font-medium text-acc-ink" : "text-ink"}`}>{r.name}</span>
          <span className="shrink-0 text-[11px] text-ink3">{plural(r.slides, "slide")}</span>
        </span>
      </button>
      {onDelete && <DeleteButton name={r.name} onDelete={onDelete} />}
    </div>
  );
}

/** One style on a row, with every slide it has. */
export function TemplateRow({ r, active, onSelect, onOpen, onDelete }: CardProps) {
  const slides = useSlides(r, true);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onSelect}
        onDoubleClick={onOpen}
        aria-pressed={active}
        aria-label={about(r, active)}
        className={`flex w-full cursor-pointer items-start gap-3 overflow-hidden rounded-lg border bg-panel px-4 py-2.5 text-left text-xs hover:bg-raise ${FOCUS} ${active ? "border-acc bg-tint hover:bg-tint" : "border-line"}`}
      >
        <span className="flex w-40 shrink-0 flex-col gap-0.5">
          <span className="truncate font-medium text-ink">{r.name}</span>
          <span className="line-clamp-3 text-[11px] leading-4 text-ink2">{r.style}</span>
          <span className="text-[11px] text-ink3">{[plural(r.slides, "slide"), r.custom ? "Yours" : active ? "Selected" : ""].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">
          {slides.map((s, i) => (
            <Picture key={`${s}-${i}`} src={ownPicture(s)} className="block h-[95px] w-[76px] shrink-0 object-cover" stand={i === 0 ? <Flat r={r} className="!h-[95px] !w-[76px] shrink-0" /> : undefined} />
          ))}
        </span>
      </button>
      {onDelete && <DeleteButton name={r.name} onDelete={onDelete} />}
    </div>
  );
}

/** The style's own colours and headline, when its picture can't be shown. */
function Flat({ r, className = "" }: { r: CarouselTemplate; className?: string }) {
  const { bg, fg } = templateStyle(r);
  return (
    <span
      className={`flex aspect-[4/5] w-full items-center justify-center overflow-hidden p-2 text-center ${className}`}
      style={{ background: bg, color: fg }}
    >
      <span className="line-clamp-4 text-[11px] leading-tight font-semibold">{r.hook}</span>
    </span>
  );
}

function DeleteButton({ name, onDelete }: { name: string; onDelete: () => void }) {
  return (
    <button
      type="button"
      onClick={onDelete}
      aria-label={`Delete the template ${name}`}
      title="Delete template"
      className={`absolute top-1.5 right-1.5 flex size-6 cursor-pointer items-center justify-center rounded-[5px] bg-panel text-ink2 hover:bg-line hover:text-ink ${FOCUS}`}
    >
      <X aria-hidden className="size-3.5" />
    </button>
  );
}
