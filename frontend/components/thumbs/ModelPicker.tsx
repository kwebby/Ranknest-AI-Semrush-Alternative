"use client";

import { useEffect, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";

/**
 * Choosing which image model renders the thumbnail, grouped by provider.
 *
 * Only models that ACCEPT REFERENCE IMAGES are listed. This feature always sends at least
 * a template design, usually a person's photo too, so a model that cannot take references
 * would silently ignore both and produce something unrelated — listing it would be an
 * invitation to a confusing, billed failure.
 *
 * Prices are normalised to "one image at your chosen size" so models billed per image, per
 * megapixel and per token can be compared at a glance. Token-billed models are marked
 * approximate, because their real cost moves with the output resolution.
 */

export interface PickerModel {
  id: string;
  provider: "openai" | "openrouter";
  name: string;
  maxReferences: number;
  maxN: number;
  wide: boolean;
  pricePerImage: number | null;
  priceUnit: "image" | "megapixel" | "token" | null;
  qualities: string[];
  resolutions: string[];
  notes?: string;
}

interface Group {
  provider: "openai" | "openrouter";
  label: string;
  configured: boolean;
  models: PickerModel[];
}

function priceLabel(m: PickerModel): string {
  if (m.pricePerImage === null) return "price unavailable";
  const approx = m.priceUnit === "token" || m.priceUnit === "megapixel" ? "≈" : "";
  const v = m.pricePerImage;
  const shown = v < 0.01 ? v.toFixed(4) : v.toFixed(3).replace(/0$/, "");
  return `${approx}$${shown}/image`;
}

export function ModelPicker({
  value,
  onChange,
  onLoaded,
  variationCount,
}: {
  value: string;
  onChange: (model: PickerModel) => void;
  /** Fires once the catalogue arrives, so a reloaded project knows what its model accepts. */
  onLoaded?: (model: PickerModel | null) => void;
  variationCount: number;
}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const json = await fetch("/api/image-models", { cache: "no-store" }).then((r) => r.json());
        if (cancelled) return;
        const gs: Group[] = json?.groups ?? [];
        setGroups(gs);
        onLoaded?.(gs.flatMap((g) => g.models).find((m) => m.id === value) ?? null);
        if (json?.note) setNote(json.note);
      } catch {
        if (!cancelled) setNote("Couldn't load the model list.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) {
    return (
      <p role="status" className="flex items-center gap-2 px-4 pt-1 pb-4 text-ink2">
        <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> Loading models…
      </p>
    );
  }

  return (
    <div className="flex flex-col">
      {note && (
        <p role="alert" className="px-4 pb-2">
          <StatusMark tone={groups.length ? "mid" : "bad"} wrap>
            {note}
          </StatusMark>
        </p>
      )}

      {groups.map((g) => (
        <div key={g.provider} role="group" aria-label={`${g.label} models`}>
          <div className="flex items-center justify-between gap-2 px-4 py-1.5 text-[11px] leading-4 text-ink2">
            <span className="flex items-center gap-1.5">
              <SiteIcon site={g.provider === "openai" ? "openai.com" : "openrouter.ai"} size={14} />
              {g.label}
              {!g.configured && <span className="rn-tag">no API key</span>}
            </span>
            <span className="tabular-nums">{g.models.length} models</span>
          </div>

          {g.models.length === 0 ? (
            <p className="px-4 pt-1 pb-3 text-ink2">None available.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {g.models.map((m) => {
                const active = m.id === value;
                const facts = [
                  `${m.maxReferences} refs`,
                  !m.wide && "no 16:9",
                  m.resolutions.length > 0 && m.resolutions.join("/"),
                  m.maxN < variationCount && "1 at a time",
                ].filter(Boolean);
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChange(m)}
                    className={`flex w-full cursor-pointer items-center gap-3 border-t border-line px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${active ? "bg-tint" : "hover:bg-raise"}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 font-medium text-ink">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{m.name}</span>
                        {active && <Check aria-hidden className="size-3.5 shrink-0 text-acc-ink" />}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-ink2">{facts.join(" · ")}</span>
                      {m.notes && <span className="block text-[11px] leading-4 text-ink2">{m.notes}</span>}
                    </span>
                    <span className="shrink-0 text-ink tabular-nums">{priceLabel(m)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}

      <p className="border-t border-line px-4 py-2.5 text-[11px] leading-4 text-ink2">
        Only models that accept reference images are listed — these generators always send a reference design, and often a photo too. “≈”
        means the provider bills per token or per megapixel, so the real figure moves with output size.
      </p>
    </div>
  );
}
