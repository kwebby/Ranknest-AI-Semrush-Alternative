"use client";

import { Plus, Trash2 } from "lucide-react";
import { FOCUS, Swatch } from "@/components/carousels/parts";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  FONT_STYLES,
  TEXT_CASES,
  TEXT_EFFECTS,
  TEXT_TREATMENTS,
  newEmphasis,
  type Position,
  type TextEmphasis,
  type TextStyleSpec,
} from "@/lib/thumbs/types";
import { trimTitle } from "@/lib/thumbs/prompt";
import { COLOR_INPUT, Field, PositionPicker } from "./Controls";
import { OptionSelect } from "./OptionSelect";

/**
 * Headline, subtitle, and per-word treatments.
 *
 * The per-word part is the reason this exists. A thumbnail usually has ONE word doing the
 * work — the number, the verdict, the payoff — and designers give that word its own
 * treatment: a colour block, a marker circle, a glow. Line-level styling cannot express
 * that, so each treatment targets an exact word and gets its own colour.
 *
 * Treatments are matched against the text you typed and are DROPPED if the word is not in
 * it, so a stale rule from an earlier headline cannot quietly instruct the model to style a
 * word that no longer exists.
 */

const SWATCHES = ["#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#111827", "#ffffff"];

export function TextDesigner({
  value,
  headline,
  onChange,
  brandColors,
}: {
  value: TextStyleSpec;
  /** The headline lives on the project, not on textStyle — passed in so word chips work. */
  headline: string;
  onChange: (patch: Partial<TextStyleSpec>) => void;
  brandColors: string[];
}) {
  const palette = [...brandColors.filter(Boolean), ...SWATCHES].slice(0, 10);

  const patchEmphasis = (id: string, patch: Partial<TextEmphasis>) =>
    onChange({ emphasis: (value.emphasis ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)) });

  const words = (target: "headline" | "subtitle", text: string) =>
    text
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => ({ target, w }));

  return (
    <>
      <Field label="Headline font">
        <OptionSelect label="Headline font" value={value.font} onChange={(font) => onChange({ font })} options={FONT_STYLES} />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Headline effect">
          <OptionSelect label="Headline effect" value={value.effect ?? "outline"} onChange={(effect) => onChange({ effect })} options={TEXT_EFFECTS} />
        </Field>
        <Field label="Letter case">
          <OptionSelect label="Letter case" value={value.textCase ?? "upper"} onChange={(textCase) => onChange({ textCase })} options={TEXT_CASES} />
        </Field>
      </div>

      <Field label="Headline position">
        <PositionPicker label="Headline position" value={value.position as Position} onChange={(position) => onChange({ position })} />
      </Field>

      <label className="rn-label">
        Subtitle (optional second line, set smaller beneath)
        <input value={value.subtitle ?? ""} onChange={(e) => onChange({ subtitle: e.target.value })} placeholder="…and it actually worked" className="rn-in" />
      </label>
      {(value.subtitle ?? "").trim() && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Subtitle font">
            <OptionSelect label="Subtitle font" value={value.subtitleFont ?? "condensed"} onChange={(subtitleFont) => onChange({ subtitleFont })} options={FONT_STYLES} />
          </Field>
          <Field label="Subtitle effect">
            <OptionSelect label="Subtitle effect" value={value.subtitleEffect ?? "none"} onChange={(subtitleEffect) => onChange({ subtitleEffect })} options={TEXT_EFFECTS} />
          </Field>
        </div>
      )}

      {/* ── one word at a time ── */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <div className="min-w-0">
          <h3 className="font-medium text-ink">Word treatments</h3>
          <p className="text-[11px] leading-4 text-ink2">Single out one word — the number, the verdict, the payoff.</p>
        </div>
        <button type="button" onClick={() => onChange({ emphasis: [...(value.emphasis ?? []), newEmphasis("headline")] })} className="rn-btn">
          <Plus aria-hidden /> Add
        </button>
      </div>

      {(value.emphasis ?? []).length === 0 ? (
        <p className="text-ink2">No word treatments yet.</p>
      ) : (
        (value.emphasis ?? []).map((e, n) => {
          const source = e.target === "subtitle" ? (value.subtitle ?? "") : trimTitle(headline);
          const known = !e.text.trim() || source.toLowerCase().includes(e.text.trim().toLowerCase());
          const name = `word treatment ${n + 1}`;
          return (
            <div key={e.id} role="group" aria-label={`Word treatment ${n + 1}`} className="flex flex-col gap-3 rounded-md border border-line bg-sunk p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  label="Line"
                  size="sm"
                  options={[
                    { value: "headline", label: "Headline" },
                    { value: "subtitle", label: "Subtitle", disabled: !(value.subtitle ?? "").trim() },
                  ]}
                  value={e.target}
                  onChange={(target) => patchEmphasis(e.id, { target })}
                />
                <button
                  type="button"
                  onClick={() => onChange({ emphasis: (value.emphasis ?? []).filter((x) => x.id !== e.id) })}
                  aria-label={`Remove ${name}`}
                  className="rn-btn rn-btn-quiet rn-btn-sm"
                >
                  <Trash2 aria-hidden /> Remove
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <label className="rn-label">
                    Which word?
                    <input value={e.text} onChange={(ev) => patchEmphasis(e.id, { text: ev.target.value })} className="rn-in" />
                  </label>
                  {/* Click a word rather than retyping it — and typos become impossible. */}
                  {source.trim() && (
                    <div role="group" aria-label="Words in that line" className="flex flex-wrap gap-1.5">
                      {words(e.target, source).map(({ w }, i) => (
                        <button
                          key={`${w}-${i}`}
                          type="button"
                          aria-pressed={e.text.trim().toLowerCase() === w.toLowerCase()}
                          onClick={() => patchEmphasis(e.id, { text: w })}
                          className={`rn-chip h-6 max-w-full px-2 ${FOCUS}`}
                        >
                          <span className="truncate">{w}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {!known && (
                    <StatusMark tone="mid" wrap className="text-[11px]">
                      Not in that line — this treatment will be skipped.
                    </StatusMark>
                  )}
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <Field label="Treatment">
                    <OptionSelect label="Treatment" value={e.treatment} onChange={(treatment) => patchEmphasis(e.id, { treatment })} options={TEXT_TREATMENTS} />
                  </Field>
                  <div role="group" aria-label="Colour" className="flex flex-wrap items-center gap-2 pl-0.5">
                    {palette.map((hex, i) => (
                      <Swatch key={`${hex}-${i}`} hex={hex} size={24} on={e.color === hex} onClick={() => patchEmphasis(e.id, { color: e.color === hex ? "" : hex })} />
                    ))}
                    <input
                      type="color"
                      onBlur={(ev) => patchEmphasis(e.id, { color: ev.target.value })}
                      aria-label={`Custom colour for ${name}`}
                      className={COLOR_INPUT}
                      title="Custom colour"
                    />
                  </div>
                  {!e.color && <p className="text-[11px] leading-4 text-ink2">Using your first brand colour.</p>}
                </div>
              </div>
            </div>
          );
        })
      )}
    </>
  );
}
