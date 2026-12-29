"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, Download, LoaderCircle, Wand2 } from "lucide-react";
import { FOCUS, Picture, Tick, frame, ownPicture } from "@/components/carousels/parts";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { ThumbVariant } from "@/lib/thumbs/types";
import { thumbFile } from "./links";

/**
 * One variation, with its own box for refining it. Each gets a full row, because you can't judge a
 * thumbnail you can hardly see. The details panel in the other views (VariantViews) uses the same parts,
 * and what you typed stays when you change view.
 *
 * Typing here, and opening anything here, never paints. Only Regenerate does.
 */

/** What the user has typed about a variation, kept while they look at it in other ways. */
export interface Refine {
  direction: string;
  /** Edit this image, or make a new one from the brief. */
  useSelf: boolean;
}

export const NO_REFINE: Refine = { direction: "", useSelf: true };

interface RefineProps {
  variant: ThumbVariant;
  title: string;
  refine: Refine;
  onRefine: (patch: Partial<Refine>) => void;
  /** This one is being painted. */
  busy: boolean;
  /** Anything is. */
  locked: boolean;
  onRegenerate: () => void;
}

export function VariantRow({ onZoom, ...props }: RefineProps & { onZoom: () => void }) {
  const { variant, busy } = props;
  const n = variant.idx + 1;
  return (
    <article aria-label={`Variation ${n}`} className="flex flex-wrap gap-4 rounded-lg border border-line bg-panel p-3.5">
      <div className="relative min-w-72 flex-[1_1_46%] self-start">
        <button type="button" onClick={onZoom} aria-label={`View variation ${n} full screen`} title="View full screen" className={`block w-full cursor-zoom-in ${FOCUS} ${frame(false)}`}>
          <Picture src={ownPicture(variant.imageUrl)} className="block aspect-video w-full object-cover" eager />
        </button>
        <span aria-hidden className="absolute bottom-2 left-2 min-w-[22px] rounded-[5px] bg-panel px-1.5 py-0.5 text-center font-semibold text-ink">
          {n}
        </span>
        {busy && <Regenerating />}
      </div>
      <div className="flex min-w-64 flex-[1_1_40%] flex-col gap-3">
        <RefineForm {...props} />
        <Made variant={variant} />
        <div className="mt-auto flex flex-wrap gap-2">
          <RegenerateButton {...props} />
          <DownloadLink {...props} />
        </div>
      </div>
    </article>
  );
}

export function Regenerating() {
  return (
    <span role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-black/60 font-medium text-white">
      <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Regenerating…
    </span>
  );
}

export function RefineForm({ refine, onRefine }: Pick<RefineProps, "refine" | "onRefine">) {
  return (
    <>
      <label className="rn-label">
        Refine this one
        <textarea
          value={refine.direction}
          onChange={(e) => onRefine({ direction: e.target.value })}
          rows={3}
          placeholder="Bigger text, move it left, warmer lighting, drop the arrow…"
          className="rn-in resize-y"
        />
      </label>
      <Tick checked={refine.useSelf} onChange={(e) => onRefine({ useSelf: e.target.checked })}>
        <span className="font-medium">Edit this image</span>
        <span className="text-ink2"> — keeps the composition. Uncheck to re-imagine from the brief.</span>
      </Tick>
    </>
  );
}

export function RegenerateButton({ busy, locked, onRegenerate, className = "" }: Pick<RefineProps, "busy" | "locked" | "onRegenerate"> & { className?: string }) {
  return (
    <button type="button" onClick={onRegenerate} disabled={busy || locked} className={`rn-btn rn-btn-pri ${className}`}>
      {busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Wand2 aria-hidden />}
      {busy ? "Generating…" : "Regenerate"}
    </button>
  );
}

export function DownloadLink({ variant, title, className = "rn-btn", children }: { variant: ThumbVariant; title: string; className?: string; children?: ReactNode }) {
  const src = ownPicture(variant.imageUrl);
  if (!src) return null;
  return (
    <a
      href={src}
      download={thumbFile(title, variant.idx)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Download variation ${variant.idx + 1}`}
      className={className}
    >
      {children ?? (
        <>
          <Download aria-hidden /> Download
        </>
      )}
    </a>
  );
}

/**
 * Exactly how THIS image was made.
 *
 * Read from the variant, never from the project's current settings — change the model and
 * regenerate one row and the others were still made by the old one, so reading live state
 * here would confidently mislabel them.
 */
export function Made({ variant }: { variant: ThumbVariant }) {
  const [open, setOpen] = useState(false);
  const m = variant.meta ?? {};
  const refs = m.references ?? [];
  const roles = m.referenceRoles ?? [];

  const chips = [
    m.provider === "openrouter" ? "OpenRouter" : m.provider === "openai" ? "OpenAI" : null,
    m.model,
    m.aspectRatio,
    m.size,
    m.quality ? `${m.quality} quality` : null,
  ].filter(Boolean) as string[];

  if (!chips.length && !variant.prompt) return null;

  return (
    <div className="rounded-md border border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-ink hover:bg-raise ${FOCUS}`}
      >
        {m.provider && <SiteIcon site={m.provider === "openrouter" ? "openrouter.ai" : "openai.com"} size={14} />}
        <span className="min-w-0 flex-1 truncate">{chips.slice(0, 2).join(" · ") || "How this was made"}</span>
        <ChevronDown aria-hidden className={`size-3.5 shrink-0 text-ink3 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="flex flex-col gap-2.5 px-3 pt-1 pb-3">
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {chips.map((c) => (
                <span key={c} className="rn-tag max-w-full">
                  <span className="truncate">{c}</span>
                </span>
              ))}
            </div>
          )}

          {refs.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11px] leading-4 text-ink2">Reference images sent ({refs.length})</p>
              <div className="flex flex-wrap gap-2.5">
                {refs.map((r, i) => (
                  <figure key={`${r}-${i}`} className="w-[76px]">
                    <Picture src={ownPicture(r)} className="block h-[46px] w-full border border-line2 object-cover" />
                    <figcaption className="mt-1 text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">{roles[i] ?? `ref ${i + 1}`}</figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

          {variant.prompt && (
            <details>
              <summary className={`w-fit cursor-pointer rounded-sm text-[11px] leading-4 text-ink2 hover:text-ink ${FOCUS}`}>Prompt sent</summary>
              <p tabIndex={0} className={`mt-1.5 max-h-40 overflow-y-auto rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere] ${FOCUS}`}>
                {variant.prompt}
              </p>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The placeholder shown while a batch is rendering.
 *
 * One skeleton per image still to arrive, so the page fills with exactly as many rows as
 * you asked for. One spinner for a job that takes minutes wouldn't say how much is coming.
 */
export function GeneratingRow({ index, total }: { index: number; total: number }) {
  return (
    <div className="flex flex-wrap gap-4 rounded-lg border border-line bg-panel p-3.5">
      <Painting index={index} total={total} className="min-w-72 flex-[1_1_46%] self-start" />
      <div aria-hidden className="flex min-w-64 flex-[1_1_40%] flex-col gap-3">
        <span className="h-3 w-28 rounded-[3px] bg-raise" />
        <span className="h-[78px] rounded-md bg-raise" />
        <span className="h-3 w-2/3 rounded-[3px] bg-raise" />
        <span className="h-8 w-32 rounded-md bg-raise" />
      </div>
    </div>
  );
}

/** Where an image will appear. */
export function Painting({ index, total, className = "" }: { index: number; total: number; className?: string }) {
  return (
    <div
      role="status"
      className={`flex aspect-video items-center justify-center gap-2 border border-dashed border-line2 bg-raise p-2 text-center text-[11px] text-ink2 ${className}`}
    >
      <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
      {`Painting variation ${index + 1} of ${total}`}
    </div>
  );
}
