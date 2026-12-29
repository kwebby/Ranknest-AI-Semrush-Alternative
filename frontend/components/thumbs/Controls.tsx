"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ImagePlus, LoaderCircle, Trash2 } from "lucide-react";
import { FOCUS, FixLink, Picture, Swatch, ownPicture } from "@/components/carousels/parts";
import { fixFor, refusalText } from "@/components/carousels/refusal";
import { OptionSelect } from "./OptionSelect";
import { POSITIONS, normalisePosition, type Choice, type PersonSpec, type Position } from "@/lib/thumbs/types";

/**
 * Controls the Thumb AI form shares.
 *
 * Every list of choices here also takes the user's own words (OptionSelect's "Custom…"). They're
 * saved, and sent to the model word for word.
 */

/**
 * A name above a control that isn't a plain text field. The control names itself for screen readers
 * (OptionSelect's `label`, for one). For a text field, use a `rn-label` label.
 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p aria-hidden className="text-[11px] leading-4 text-ink2">
        {label}
      </p>
      {children}
    </div>
  );
}

/**
 * A 3x3 grid rather than a row of nine buttons.
 *
 * The control mirrors the frame it is describing, so "bottom right" is picked by clicking
 * bottom-right — no label-reading required.
 */
export function PositionPicker({ label, value, onChange }: { /** What's being placed, for screen readers. */ label: string; value: Position; onChange: (p: Position) => void }) {
  const current = normalisePosition(value);
  return (
    <div className="flex items-center gap-3">
      <div role="group" aria-label={label} className="grid shrink-0 grid-cols-[repeat(3,38px)] gap-[3px]">
        {POSITIONS.map((p) => {
          const active = current === p.v;
          return (
            <button
              key={p.v}
              type="button"
              onClick={() => onChange(p.v)}
              title={p.l}
              aria-label={p.l}
              aria-pressed={active}
              className={`h-6 cursor-pointer rounded-[3px] border ${FOCUS} ${active ? "border-acc bg-acc" : "border-line2 bg-panel hover:bg-line"}`}
            />
          );
        })}
      </div>
      <span aria-hidden className="text-ink2">
        {POSITIONS.find((p) => p.v === current)?.l ?? "Centre"}
      </span>
    </div>
  );
}

const FALLBACK_SWATCHES = ["#111827", "#ffffff", "#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899"];

/**
 * Brand colours, pulled from the property's Brand Voice when there is one, with a custom
 * picker either way. Falling back to a generic palette matters: a user with no property
 * connected still needs colours, and an empty control reads as broken.
 */
export function BrandColors({
  colors,
  onChange,
  property,
}: {
  colors: string[];
  onChange: (c: string[]) => void;
  property?: string | null;
}) {
  const [brand, setBrand] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  /** Why the brand's colours couldn't be read. Having none isn't a problem, and the palette always works. */
  const [trouble, setTrouble] = useState<{ text: string; fix: "sites" | "keys" | null } | null>(null);

  useEffect(() => {
    // Never the last site's colours, or what was wrong with them.
    setBrand([]);
    setTrouble(null);
    if (!property) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const json = await fetch(`/api/brand?property=${encodeURIComponent(property)}`, {
          cache: "no-store",
        }).then((r) => r.json());
        const hexes: string[] = (json?.brain?.colors?.brand ?? [])
          .map((c: { hex?: string }) => c.hex)
          .filter(Boolean);
        if (cancelled) return;
        setBrand(hexes.slice(0, 8));
        if (json?.error) setTrouble({ text: refusalText(json) ?? "Your brand colours couldn't be loaded.", fix: fixFor(json.error) });
      } catch {
        if (!cancelled) setTrouble({ text: "Your brand colours couldn't be loaded.", fix: null });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [property]);

  const toggle = (hex: string) =>
    onChange(colors.includes(hex) ? colors.filter((c) => c !== hex) : [...colors, hex].slice(0, 4));

  const swatches = (hexes: string[]) => hexes.map((hex) => <Swatch key={hex} hex={hex} on={colors.includes(hex)} onClick={() => toggle(hex)} />);

  return (
    <>
      {brand.length > 0 && (
        <div role="group" aria-label="From your Brand Voice" className="flex flex-col gap-2">
          <p className="text-[11px] leading-4 text-ink2">From your Brand Voice</p>
          <div className="flex flex-wrap gap-2.5 pl-0.5">{swatches(brand)}</div>
        </div>
      )}
      {trouble && (
        <p role="status" className="text-[11px] leading-4 text-ink2">
          {trouble.text} {trouble.fix && <FixLink fix={trouble.fix} />}
        </p>
      )}
      <div role="group" aria-label="Palette" className="flex flex-col gap-2">
        <p className="text-[11px] leading-4 text-ink2">{brand.length ? "Or pick another" : loading ? "Loading your brand colours…" : "Palette"}</p>
        <div className="flex flex-wrap items-center gap-2.5 pl-0.5">
          {swatches(FALLBACK_SWATCHES)}
          <label className="flex items-center gap-2 text-ink2" title="Custom colour — pick, then click away to add">
            {/* onBlur, not onChange: a colour input fires continuously while dragging. */}
            <input
              type="color"
              onBlur={(e) => {
                const hex = e.target.value;
                if (!colors.includes(hex)) onChange([...colors, hex].slice(0, 4));
              }}
              className={COLOR_INPUT}
            />
            Custom colour
          </label>
        </div>
      </div>
      {colors.length > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] leading-4 text-ink2">{`${colors.length} selected · the first is the dominant accent`}</p>
          <button type="button" onClick={() => onChange([])} className="rn-btn rn-btn-quiet rn-btn-sm">
            Clear
          </button>
        </div>
      )}
    </>
  );
}

export const COLOR_INPUT = `h-7 w-8 shrink-0 cursor-pointer rounded border border-line2 bg-transparent p-0.5 ${FOCUS}`;

/** One person: photo preview, expression, clothing, notes, and their own placement. */
export function PersonCard({
  person,
  index,
  total,
  onChange,
  onRemove,
  onUpload,
  uploading,
  expressions,
  clothing,
}: {
  person: PersonSpec;
  index: number;
  total: number;
  onChange: (patch: Partial<PersonSpec>) => void;
  onRemove: () => void;
  onUpload: (files: FileList | null) => void;
  uploading: boolean;
  expressions: Choice[];
  clothing: Choice[];
}) {
  const name = `Person ${index + 1}`;
  return (
    <div role="group" aria-label={name} className="flex flex-col gap-3 rounded-md border border-line bg-sunk p-3">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="font-medium text-ink">{name}</h3>
        {total > 1 && (
          <button type="button" onClick={onRemove} aria-label={`Remove ${name.toLowerCase()}`} title="Remove this person" className="rn-btn rn-btn-quiet rn-btn-sm">
            <Trash2 aria-hidden /> Remove
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-3.5">
        <div className="flex w-[104px] shrink-0 flex-col gap-1.5">
          {person.imageRef ? (
            <>
              <Picture src={ownPicture(person.imageRef)} alt={`${name}'s photo`} className="block size-[104px] border border-line2 object-cover" eager />
              <button type="button" onClick={() => onChange({ imageRef: null })} className="rn-btn rn-btn-quiet rn-btn-sm">
                Remove photo
              </button>
            </>
          ) : (
            <label className="flex size-[104px] cursor-pointer flex-col items-center justify-center gap-1.5 border border-dashed border-line2 bg-panel text-[11px] text-ink2 hover:text-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-acc">
              {uploading ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : <ImagePlus aria-hidden className="size-4" />}
              {uploading ? "Uploading…" : "Add photo"}
              <input type="file" accept="image/*" aria-label={`Add a photo of ${name.toLowerCase()}`} onChange={(e) => onUpload(e.target.files)} className="sr-only" />
            </label>
          )}
        </div>

        <div className="flex min-w-52 flex-1 flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Expression">
              <OptionSelect label="Expression" value={person.expression} onChange={(v) => onChange({ expression: v })} options={expressions} />
            </Field>
            <Field label="Clothing">
              <OptionSelect label="Clothing" value={person.clothing} onChange={(v) => onChange({ clothing: v })} options={clothing} />
            </Field>
          </div>

          <Field label="Where to place them">
            <PositionPicker label={`Where to place ${name.toLowerCase()}`} value={person.position} onChange={(p) => onChange({ position: p })} />
          </Field>

          <label className="rn-label">
            Anything else (optional)
            <input value={person.notes ?? ""} onChange={(e) => onChange({ notes: e.target.value })} placeholder="Holding a laptop, pointing at the screen…" className="rn-in" />
          </label>
        </div>
      </div>
    </div>
  );
}
