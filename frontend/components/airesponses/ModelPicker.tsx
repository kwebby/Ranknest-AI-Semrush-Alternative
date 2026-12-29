"use client";

import { Brain, Check, LoaderCircle, RotateCw } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Segmented } from "@/components/v2/Segmented";
import { GOOGLE_AI_MODE_PRICE, usd } from "@/lib/dataforseo/prices";
import { FOCUS } from "./parts";
import { PROVIDER_ORDER, providerMeta, type AiModel, type AiModeMarket, type ProviderId } from "./model";

/**
 * Which assistants to ask: a card each, with its model and web search. Google AI Mode has a country, a
 * language and a device instead. Nothing here asks anything: loading or reloading a model list is free.
 */

export interface PickerState {
  selected: Record<string, boolean>;
  model: Record<string, string>;
  webSearch: Record<string, boolean>;
  models: Record<string, AiModel[]>;
  modelsLoading: Record<string, boolean>;
}

/**
 * A card's menu is wider than the card, and opens to its left. In the first columns there's no room
 * there, so theirs open to the right: with three cards in a row (the first and fourth), or five (the
 * first two).
 */
const MENU_SIDE = [
  "[&_.rn-pop]:right-auto [&_.rn-pop]:left-0",
  "min-[1400px]:[&_.rn-pop]:right-auto min-[1400px]:[&_.rn-pop]:left-0",
  "",
  "max-[1399px]:[&_.rn-pop]:right-auto max-[1399px]:[&_.rn-pop]:left-0",
];

interface Choice {
  value: string;
  label: string;
}

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none ${on ? "bg-acc" : "bg-ink3"}`}
    >
      <span className={`inline-block size-4 rounded-full bg-panel transition-transform motion-reduce:transition-none ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
    </button>
  );
}

/** Google AI Mode's controls inside its card: country, language, device — and its price. */
function AiModeControls({ market, onChange, countries, languages }: { market: AiModeMarket; onChange: (patch: Partial<AiModeMarket>) => void; countries: Choice[]; languages: Choice[] }) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div role="group" aria-label="Google AI Mode country">
        <SearchableSelect value={market.location} onChange={(location) => onChange({ location })} options={countries} placeholder="Country" widthClass="w-full" />
      </div>
      <div role="group" aria-label="Google AI Mode language">
        <SearchableSelect value={market.language} onChange={(language) => onChange({ language })} options={languages} placeholder="Language" widthClass="w-full" />
      </div>
      <Segmented
        label="Google AI Mode device"
        size="sm"
        className="w-full [&>button]:flex-1"
        options={[
          { value: "desktop", label: "Desktop", title: "Desktop answer" },
          { value: "mobile", label: "Mobile", title: "Mobile answer" },
        ]}
        value={market.device}
        onChange={(device) => onChange({ device })}
      />
      <span className="text-[11px] leading-4 text-ink2">{usd(GOOGLE_AI_MODE_PRICE.live)} an answer</span>
    </div>
  );
}

export function ModelPicker({
  state,
  onToggle,
  onModelChange,
  onWebSearchChange,
  onRefreshModels,
  aiMode,
}: {
  state: PickerState;
  onToggle: (provider: ProviderId) => void;
  onModelChange: (provider: ProviderId, model: string) => void;
  onWebSearchChange: (provider: ProviderId, on: boolean) => void;
  onRefreshModels: (provider: ProviderId) => void;
  aiMode: { market: AiModeMarket; onChange: (patch: Partial<AiModeMarket>) => void; countries: Choice[]; languages: Choice[] };
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id="air-models" className="text-[11px] leading-4 text-ink2">
        Models — pick one or more
      </span>
      <div role="group" aria-labelledby="air-models" className="grid grid-cols-3 items-start gap-2 min-[1400px]:grid-cols-5">
        {PROVIDER_ORDER.map((id, i) => {
          const meta = providerMeta(id);
          const isOn = !!state.selected[id];
          const models = state.models[id] ?? [];
          const loading = state.modelsLoading[id];
          const modelName = state.model[id] ?? "";
          const model = models.find((m) => m.name === modelName);
          // Unknown models are assumed to support web search until the list says otherwise.
          const supportsWeb = !model || !!model.webSearch;
          return (
            <div
              key={id}
              className={`min-w-0 rounded-lg border p-2 text-xs ${isOn ? "border-acc bg-tint" : "border-line2"} ${MENU_SIDE[i] ?? ""}`}
            >
              <button type="button" onClick={() => onToggle(id)} aria-pressed={isOn} className={`flex w-full cursor-pointer items-center gap-1.5 rounded text-left ${FOCUS}`}>
                <BrandIcon name={meta.icon} size={24} showTitle={false} />
                <span className="min-w-0 flex-1">
                  <span className="block leading-4 font-semibold text-ink">{meta.label}</span>
                  <span className="block text-[11px] leading-4 text-ink2">{meta.maker}</span>
                </span>
                <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center rounded border ${isOn ? "border-acc bg-acc text-on-acc" : "border-ink3"}`}>
                  {isOn && <Check className="size-3" strokeWidth={3} />}
                </span>
              </button>

              {isOn && id === "ai_mode" && <AiModeControls {...aiMode} />}

              {isOn && id !== "ai_mode" && (
                <div className="mt-2 flex flex-col gap-2">
                  {loading && models.length === 0 ? (
                    <span role="status" className="flex min-h-8 items-center gap-1.5 text-ink2">
                      <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> loading models…
                    </span>
                  ) : (
                    <div role="group" aria-label={`${meta.label} model`} className="flex items-center gap-1">
                      <div className="min-w-0 flex-1">
                        <SearchableSelect value={modelName} onChange={(value) => onModelChange(id, value)} options={models.map((m) => ({ value: m.name, label: m.name }))} placeholder="Pick a model" widthClass="w-full" />
                      </div>
                      <button
                        type="button"
                        onClick={() => onRefreshModels(id)}
                        title="Reload latest models"
                        aria-label={`Reload latest ${meta.label} models`}
                        className="rn-btn rn-btn-quiet rn-btn-icon w-7"
                      >
                        <RotateCw aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : undefined} />
                      </button>
                    </div>
                  )}
                  <div className="flex min-h-5 flex-wrap items-center justify-between gap-1">
                    <span className="flex items-center gap-1.5 text-ink">
                      Web
                      <Switch on={!!state.webSearch[id] && supportsWeb} disabled={!supportsWeb} label={`${meta.label} web search`} onChange={(next) => onWebSearchChange(id, next)} />
                    </span>
                    {model?.reasoning && (
                      <span className="rn-tag">
                        <Brain aria-hidden className="size-3" /> reason
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
