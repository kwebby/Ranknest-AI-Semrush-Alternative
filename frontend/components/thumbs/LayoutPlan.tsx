"use client";

import { useState } from "react";
import { DOTS, FOCUS, frame } from "@/components/carousels/parts";
import { Segmented } from "@/components/v2/Segmented";
import { trimTitle } from "@/lib/thumbs/prompt";
import { POSITIONS, normalisePosition, type Position, type ThumbSpec } from "@/lib/thumbs/types";

/**
 * The form's placement choices on one frame: choose a part, then click where it goes. It changes the
 * same values as the form's own position pickers. It's a plan and not a preview, so nothing is painted
 * or sent, and the model decides the exact size and spot.
 */

interface Part {
  key: string;
  name: string;
  /** What the frame shows for it. */
  words: string;
  at: Position;
  move: (to: Position) => void;
}

const CASES: Record<string, (s: string) => string> = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  title: (s) => s.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1)),
};

export function LayoutPlan({ spec, onChange }: { spec: ThumbSpec; onChange: (change: (spec: ThumbSpec) => ThumbSpec) => void }) {
  const [picked, setPicked] = useState("headline");

  const headline = trimTitle(spec.title).trim();
  const parts: Part[] = [
    {
      key: "headline",
      name: "Headline",
      words: headline ? (CASES[spec.textStyle.textCase]?.(headline) ?? headline) : "Your headline",
      at: spec.textStyle.position,
      move: (position) => onChange((s) => ({ ...s, textStyle: { ...s.textStyle, position } })),
    },
    ...spec.persons.map((p, i): Part => ({
      key: p.id,
      name: `Person ${i + 1}`,
      words: `Person ${i + 1}`,
      at: p.position,
      move: (position) => onChange((s) => ({ ...s, persons: s.persons.map((x) => (x.id === p.id ? { ...x, position } : x)) })),
    })),
    ...(spec.extras.screenshots.length
      ? [
          {
            key: "shots",
            name: "Screenshots",
            words: "Screenshots",
            at: spec.extras.screenshotPosition,
            move: (screenshotPosition: Position) => onChange((s) => ({ ...s, extras: { ...s.extras, screenshotPosition } })),
          },
        ]
      : []),
  ];
  // A person may have been removed on the form since it was picked.
  const part = parts.find((p) => p.key === picked) ?? parts[0];
  const at = normalisePosition(part.at);
  const [w, h] = spec.aspectRatio.split(":").map(Number);
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9;

  return (
    <section aria-labelledby="layout-plan" className="rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <h2 id="layout-plan" className="font-semibold text-ink">
          Place each part
        </h2>
        <div className="max-w-full overflow-x-auto">
          <Segmented label="Part to place" size="sm" options={parts.map((p) => ({ value: p.key, label: p.name }))} value={part.key} onChange={setPicked} />
        </div>
      </div>
      <div className={`flex flex-wrap items-start justify-center gap-6 rounded-b-lg p-5 ${DOTS}`}>
        <div className="max-w-full min-w-0" style={{ width: `min(620px, ${Math.round(420 * ratio)}px)` }}>
          <p className="mb-1.5 text-[11px] leading-4 text-acc-ink">{`${spec.aspectRatio} frame · placing ${part.name}`}</p>
          <div className={`relative bg-panel ${frame(true)}`} style={{ aspectRatio: ratio }}>
            <Pieces parts={parts} picked={part.key} />
            <div role="group" aria-label={`Where to place: ${part.name}`} className="absolute inset-0 grid grid-cols-3 grid-rows-3">
              {POSITIONS.map((p) => (
                <button
                  key={p.v}
                  type="button"
                  aria-label={p.l}
                  title={p.l}
                  aria-pressed={p.v === at}
                  onClick={() => part.move(p.v)}
                  className={`cursor-pointer border border-dashed border-line2 hover:bg-acc/10 focus-visible:z-10 ${FOCUS} ${p.v === at ? "shadow-[inset_0_0_0_2px_var(--acc)]" : ""}`}
                />
              ))}
            </div>
          </div>
          <p aria-live="polite" className="mt-3 text-[11px] leading-4 text-ink2">
            {`${part.name}: ${POSITIONS.find((p) => p.v === at)?.l ?? "Centre"}. This is a plan. The model decides the exact size and spot.`}
          </p>
        </div>
        <div className="w-[120px] shrink-0">
          <p className="mb-1.5 text-[11px] leading-4 text-ink3">At 120 px wide</p>
          <div aria-hidden className="relative w-[120px] border border-line2 bg-panel" style={{ aspectRatio: ratio }}>
            <Pieces parts={parts} small />
          </div>
          <p className="mt-2 text-[11px] leading-4 text-ink2">If the headline is hard to read here, make it shorter.</p>
        </div>
      </div>
    </section>
  );
}

/** Each part in its own cell of a three-by-three grid. Parts in the same cell share it. */
function Pieces({ parts, picked, small = false }: { parts: Part[]; picked?: string; small?: boolean }) {
  return (
    <div className="absolute inset-0 grid grid-cols-3 grid-rows-3">
      {POSITIONS.map((p) => (
        <div key={p.v} className={`flex min-h-0 min-w-0 flex-col items-stretch justify-center overflow-hidden ${small ? "gap-px p-px" : "gap-1 p-1.5"}`}>
          {parts
            .filter((x) => normalisePosition(x.at) === p.v)
            .map((x) => (
              <span
                key={x.key}
                className={`min-w-0 overflow-hidden rounded-[2px] text-center ${
                  x.key === "headline" ? "bg-ink font-semibold text-panel" : "bg-raise text-ink2"
                } ${small ? "px-px text-[7px]! leading-[9px]!" : "line-clamp-3 px-1.5 py-1 leading-tight"} ${x.key === picked ? "outline outline-acc" : ""}`}
              >
                {small && x.key !== "headline" ? "" : x.words}
                {small && x.key !== "headline" && <span className="block h-3" />}
              </span>
            ))}
        </div>
      ))}
    </div>
  );
}
