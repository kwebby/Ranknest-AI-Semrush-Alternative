"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Palette } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { builtInTemplate } from "@/lib/carousels/templates";
import type { EditorBrandConfig, EditorDoc } from "@/lib/carousels/useCarousels";
import { FOCUS, FixLink, Swatch, plural } from "./parts";
import { fixFor, refusalText, type Refusal } from "./refusal";

/**
 * The editor's colours menu, for forcing colours onto the painted slides. It offers the template's own
 * colours and, when the carousel belongs to a property, the colours in that property's Brand Voice.
 *
 * Choosing colours paints nothing. They apply the next time a slide is painted, as its last line says.
 */

interface BrandBrainResponse extends Refusal {
  brain?: {
    colors?: {
      brand?: { hex?: string }[];
      neutrals?: { hex?: string }[];
    };
  };
}

export function ColorControl({
  doc,
  onChange,
}: {
  doc: EditorDoc;
  onChange: (brand: EditorBrandConfig) => void;
}) {
  const [open, setOpen] = useState(false);
  const [brandColors, setBrandColors] = useState<string[]>([]);
  /** Why the brand's colors couldn't be read. Having none isn't a problem. */
  const [trouble, setTrouble] = useState<{ text: string; fix: "sites" | "keys" | null } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const templateColors =
    (doc.source?.templateColors?.length
      ? doc.source.templateColors
      : builtInTemplate(doc.presetId)?.colors) ?? [];
  const chosen = (doc.brand.colors ?? []).filter(Boolean);
  const chosenSet = new Set(chosen.map((c) => c.toLowerCase()));
  const theme = doc.brand.theme ?? "auto";

  useEffect(() => {
    // Never the last carousel's site's colours, or what was wrong with them.
    setBrandColors([]);
    setTrouble(null);
    if (!doc.property) return;
    let cancelled = false;
    fetch(`/api/brand?property=${encodeURIComponent(doc.property)}`)
      .then((r) => r.json())
      .then((json: BrandBrainResponse) => {
        if (cancelled) return;
        if (json?.error) {
          setBrandColors([]);
          setTrouble({ text: refusalText(json) ?? "Your brand colors couldn't be loaded.", fix: fixFor(json.error) });
          return;
        }
        setTrouble(null);
        const colors = json?.brain?.colors;
        if (!colors) return;
        setBrandColors(
          Array.from(
            new Set(
              [...(colors.brand ?? []), ...(colors.neutrals ?? [])]
                .map((c) => c?.hex)
                .filter((hex): hex is string => Boolean(hex))
                .map((hex) => hex.toLowerCase()),
            ),
          ).slice(0, 10),
        );
      })
      .catch(() => {
        if (!cancelled) setTrouble({ text: "Your brand colors couldn't be loaded.", fix: null });
      });
    return () => {
      cancelled = true;
    };
  }, [doc.property]);

  const patch = (next: Partial<EditorBrandConfig>) => onChange({ ...doc.brand, ...next });

  const toggle = (color: string) => {
    const next = chosen.slice();
    const at = next.findIndex((c) => c.toLowerCase() === color.toLowerCase());
    if (at >= 0) next.splice(at, 1);
    else next.push(color);
    patch({ colors: next });
  };

  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} className="rn-btn">
        <Palette aria-hidden />
        Colors
        {chosen.length > 0 && (
          <span role="img" aria-label={plural(chosen.length, "color forced", "colors forced")} className="flex -space-x-1">
            {chosen.slice(0, 4).map((c, i) => (
              <span key={i} className="size-2.5 rounded-full border border-line2" style={{ background: c }} />
            ))}
          </span>
        )}
      </button>

      {open && (
        <div role="group" aria-label="Colors" className="rn-pop absolute top-full right-0 z-30 mt-1.5 max-h-[60vh] w-[300px] gap-3.5 overflow-y-auto p-3 text-xs max-[1060px]:-right-36">
          <Swatches
            title="Template colors"
            colors={templateColors}
            chosenSet={chosenSet}
            onToggle={toggle}
            onUseAll={() => patch({ colors: Array.from(new Set([...chosen, ...templateColors])) })}
          />

          {brandColors.length > 0 ? (
            <Swatches
              title="Your brand colors"
              colors={brandColors}
              chosenSet={chosenSet}
              onToggle={toggle}
              onUseAll={() => patch({ colors: Array.from(new Set([...chosen, ...brandColors])) })}
            />
          ) : trouble ? (
            <p role="status" className="text-ink2">
              {trouble.text} {trouble.fix && <FixLink fix={trouble.fix} />}
            </p>
          ) : (
            <p className="text-ink2">
              No brand colors found for this property. Build its{" "}
              <Link href="/brand-voice" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
                Brand Voice
              </Link>{" "}
              to pull brand colors here.
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">Theme</span>
            <Segmented
              label="Theme"
              size="sm"
              options={[
                { value: "auto", label: "Auto" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
              value={theme}
              onChange={(t) => patch({ theme: t })}
            />
          </div>

          <div className="flex min-h-7 items-center justify-between gap-2">
            <span className="text-ink2">{chosen.length ? `${plural(chosen.length, "color")} forced` : "Using template colors"}</span>
            {chosen.length > 0 && (
              <button type="button" onClick={() => patch({ colors: [] })} className="rn-btn rn-btn-quiet rn-btn-sm">
                Reset to template
              </button>
            )}
          </div>

          <p className="text-[11px] leading-4 text-ink2">Pick colors from either set. Regenerate slides to apply.</p>
        </div>
      )}
    </div>
  );
}

function Swatches({
  title,
  colors,
  chosenSet,
  onToggle,
  onUseAll,
}: {
  title: string;
  colors: string[];
  chosenSet: Set<string>;
  onToggle: (color: string) => void;
  onUseAll: () => void;
}) {
  if (!colors.length) return null;
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink">{title}</span>
        <button type="button" onClick={onUseAll} className="rn-btn rn-btn-quiet rn-btn-sm -mr-2">
          Use all
        </button>
      </div>
      <div className="flex flex-wrap gap-2.5 pl-0.5">
        {colors.map((c) => (
          <Swatch key={c} hex={c} on={chosenSet.has(c.toLowerCase())} onClick={() => onToggle(c)} />
        ))}
      </div>
    </div>
  );
}
