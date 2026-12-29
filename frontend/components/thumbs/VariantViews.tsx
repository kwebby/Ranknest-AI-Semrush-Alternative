"use client";

import type { ReactNode } from "react";
import { Maximize2 } from "lucide-react";
import { DOTS, DetailHead, DetailSection, FOCUS, Picture, frame, ownPicture } from "@/components/carousels/parts";
import { Segmented } from "@/components/v2/Segmented";
import type { ThumbVariant } from "@/lib/thumbs/types";
import { DownloadLink, Made, Painting, RefineForm, RegenerateButton, Regenerating, type Refine } from "./VariantRow";

/**
 * Other ways to look at the finished variations: together, at the small sizes they're really seen at,
 * and two side by side. Looking at one, or picking one, never paints.
 */

export type VariantView = "rows" | "sheet" | "small" | "compare";
export const VARIANT_VIEWS: { value: VariantView; label: string }[] = [
  { value: "rows", label: "Variations" },
  { value: "sheet", label: "Contact sheet" },
  { value: "small", label: "Small sizes" },
  { value: "compare", label: "Compare" },
];

interface ViewProps {
  variants: ThumbVariant[];
  /** The one in the details panel. */
  sel: string | undefined;
  onPick: (id: string) => void;
  /** The one being painted again. */
  redoing: string | null;
}

const alt = (v: ThumbVariant) => `Variation ${v.idx + 1}`;

/** `waiting`: how many more are on their way. */
export function ContactSheet({ variants, sel, onPick, redoing, waiting }: ViewProps & { waiting: number }) {
  return (
    <div className={`rounded-lg border border-line p-5 ${DOTS}`}>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))] gap-x-6 gap-y-5">
        {variants.map((v) => {
          const on = v.id === sel;
          return (
            <li key={v.id}>
              <span aria-hidden className={`mb-1.5 block text-[11px] leading-4 ${on ? "text-acc-ink" : "text-ink3"}`}>
                {alt(v)}
              </span>
              <button type="button" aria-pressed={on} aria-label={alt(v)} onClick={() => onPick(v.id)} className={`relative block w-full cursor-pointer ${FOCUS} ${frame(on)}`}>
                <Picture src={ownPicture(v.imageUrl)} className="block aspect-video w-full object-cover" />
                {redoing === v.id && <Regenerating />}
              </button>
            </li>
          );
        })}
        {Array.from({ length: waiting }, (_, i) => (
          <li key={`new-${i}`}>
            <span aria-hidden className="mb-1.5 block text-[11px] leading-4 text-ink3">
              New
            </span>
            <Painting index={i} total={waiting} />
          </li>
        ))}
      </ul>
    </div>
  );
}

const SMALL = [320, 168, 120];

export function SmallSizes({ variants, sel, onPick }: ViewProps) {
  return (
    <section aria-labelledby="small-sizes" className="rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h2 id="small-sizes" className="font-semibold text-ink">
          Can you still read it?
        </h2>
        <span className="text-[11px] text-ink2">A thumbnail is judged at about 120 px wide</span>
      </div>
      <div className="overflow-x-auto">
        <div aria-hidden className="grid min-w-[730px] grid-cols-[24px_320px_168px_120px] gap-x-5 px-4 pt-2.5 text-[11px] text-ink2">
          <span />
          {SMALL.map((w) => (
            <span key={w}>{w} px wide</span>
          ))}
        </div>
        <ul className="min-w-[730px]">
          {variants.map((v) => (
            <li key={v.id} className="border-t border-line first:border-t-0">
              <button
                type="button"
                aria-pressed={v.id === sel}
                aria-label={`${alt(v)}, at 320, 168 and 120 pixels wide`}
                onClick={() => onPick(v.id)}
                className={`grid w-full cursor-pointer grid-cols-[24px_320px_168px_120px] items-start gap-x-5 px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${v.id === sel ? "bg-tint" : "hover:bg-raise"}`}
              >
                <span className="font-medium text-ink tabular-nums">{v.idx + 1}</span>
                {SMALL.map((w) => (
                  <Picture key={w} src={ownPicture(v.imageUrl)} className="block aspect-video object-cover" style={{ width: w }} />
                ))}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Two variations, large and small. `pair` holds their ids: the first two, until others are chosen. */
export function Compare({ variants, sel, onPick, pair, onPair }: ViewProps & { pair: [string, string]; onPair: (pair: [string, string]) => void }) {
  if (variants.length < 2) {
    return <p className="rounded-lg border border-line bg-panel px-5 py-9 text-center text-ink2">Comparing needs two variations. Generate one more.</p>;
  }
  const options = variants.map((v) => ({ value: v.id, label: String(v.idx + 1) }));
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-start gap-3">
      {pair.map((id, side) => {
        const v = variants.find((x) => x.id === id) ?? variants[side];
        const on = v.id === sel;
        return (
          <section key={side} aria-label={side ? "Right" : "Left"} className="min-w-0 rounded-lg border border-line bg-panel">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
              <h2 className="font-semibold text-ink">{alt(v)}</h2>
              <div className="max-w-full overflow-x-auto">
                <Segmented
                  label={side ? "Variation on the right" : "Variation on the left"}
                  size="sm"
                  options={options}
                  value={v.id}
                  onChange={(next) => onPair(side ? [pair[0], next] : [next, pair[1]])}
                />
              </div>
            </div>
            <div className="flex flex-col gap-3 p-4">
              {["Full width", "168 px wide", "120 px wide"].map((label, i) => (
                <div key={label} className="flex flex-col gap-1.5">
                  <span className="text-[11px] leading-4 text-ink2">{label}</span>
                  <Picture src={ownPicture(v.imageUrl)} alt={i ? "" : alt(v)} className="block aspect-video max-w-full object-cover" style={{ width: [undefined, 168, 120][i] ?? "100%" }} eager />
                </div>
              ))}
              <button type="button" aria-pressed={on} onClick={() => onPick(v.id)} className={`rn-chip self-start ${FOCUS}`}>
                {on ? "Selected to refine" : "Refine this one"}
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** The details panel in those views: the same tools a row has. */
export function VariantDetails({
  variant,
  total,
  title,
  refine,
  onRefine,
  busy,
  locked,
  onRegenerate,
  onZoom,
  onClose,
}: {
  variant: ThumbVariant;
  total: number;
  title: string;
  refine: Refine;
  onRefine: (patch: Partial<Refine>) => void;
  busy: boolean;
  locked: boolean;
  onRegenerate: () => void;
  onZoom: () => void;
  onClose?: () => void;
}): ReactNode {
  return (
    // Room to scroll clear of the corner buttons.
    <div className="pb-14">
      <DetailHead kind={`${total} variations`} name={alt(variant)} onClose={onClose} />
      <DetailSection>
        <RefineForm refine={refine} onRefine={onRefine} />
        <RegenerateButton busy={busy} locked={locked} onRegenerate={onRegenerate} className="w-full" />
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onZoom} className="rn-btn">
            <Maximize2 aria-hidden /> Full screen
          </button>
          <DownloadLink variant={variant} title={title} />
        </div>
      </DetailSection>
      <DetailSection title="How it was made">
        <Made key={variant.id} variant={variant} />
      </DetailSection>
    </div>
  );
}
