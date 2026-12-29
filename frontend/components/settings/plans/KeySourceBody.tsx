"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, RefreshCw, Search } from "lucide-react";
import { Button, Note } from "../ui";
import { INPUT_CLASS } from "../primitives";
import { BodySkeleton } from "./parts";

/**
 * The model list of a key source (OpenRouter or OpenAI): the provider's live catalogue, searched
 * and picked. It is what the "AI Model" card used to be — the catalogue can only be read once the
 * key is saved, so without one the body says where to add it.
 *
 * Picking a row switches AI to this key and model at once (the parent writes AI_PROVIDER and
 * AI_MODEL), the same as choosing a plan's model.
 */

interface ModelEntry {
  id: string;
  name: string;
}

export function KeySourceBody({
  provider,
  hasKey,
  active,
  model,
  onModel,
}: {
  provider: "openrouter" | "openai";
  hasKey: boolean;
  /** AI runs on this key now (false while it is only being set up). */
  active: boolean;
  /** The model in use when active, else the one this source would use. */
  model: string;
  onModel: (id: string) => void;
}) {
  const [models, setModels] = useState<ModelEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const label = provider === "openai" ? "OpenAI" : "OpenRouter";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/settings/models?provider=${provider}`, { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as { models?: ModelEntry[]; error?: string };
      if (!res.ok || json.error) {
        setModels([]);
        setError(
          json.error === "no_key"
            ? `Save your ${label} key in API Keys above (Save & sync to .env) first, then reload.`
            : `Couldn't read ${label}'s models — the key may be invalid.`,
        );
      } else {
        setModels(json.models ?? []);
      }
    } catch {
      setModels([]);
      setError(`Couldn't reach ${label}.`);
    } finally {
      setLoading(false);
    }
  }, [provider, label]);

  useEffect(() => {
    if (!hasKey) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [hasKey, load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = models ?? [];
    return (q ? list.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : list).slice(0, 300);
  }, [models, filter]);

  if (!hasKey)
    return (
      <Note tone="warn">
        No {label} key saved yet{active ? ", so AI features are off" : ""}. Add it in <b>API Keys</b> above and choose{" "}
        <b>Save &amp; sync to .env</b>, then pick a model here.
      </Note>
    );

  if (models === null) return <BodySkeleton />;

  return (
    <>
      {!active && (
        <p className="text-xs text-ink2">
          Pick a model to switch AI to your {label} key. Until you do, AI keeps running on your current choice.
        </p>
      )}
      {error && <Note tone="error">{error}</Note>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink3" aria-hidden />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search models…"
            aria-label={`Search ${label} models`}
            className={`${INPUT_CLASS} bg-panel pl-8`}
          />
        </div>
        <Button busy={loading} onClick={() => void load()}>
          {!loading && <RefreshCw aria-hidden />} Reload
        </Button>
        {models.length > 0 && (
          <span className="text-[11px] text-ink2">{models.length} models</span>
        )}
      </div>
      {models.length > 0 && (
        <div
          role="group"
          aria-label={`${label} models`}
          className="max-h-64 overflow-y-auto rounded-md border border-line bg-panel"
        >
          {shown.map((m) => {
            const on = active && model === m.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={on}
                onClick={() => onModel(m.id)}
                className={`flex w-full cursor-pointer items-center justify-between gap-3 border-b border-line px-3 py-2 text-left text-xs last:border-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-acc ${
                  on ? "bg-tint" : "hover:bg-raise"
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate font-mono text-[11px] text-ink">{m.id}</span>
                  {m.name && m.name !== m.id && (
                    <span className="block truncate text-[11px] text-ink2">{m.name}</span>
                  )}
                </span>
                {on && (
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-acc-ink">
                    <Check className="size-3.5" aria-hidden /> In use
                  </span>
                )}
              </button>
            );
          })}
          {shown.length === 0 && (
            <p className="px-3 py-4 text-center text-xs text-ink2">No models match “{filter}”.</p>
          )}
        </div>
      )}
      {active && model && (
        <p className="text-xs text-ink2">
          In use: <span className="font-mono text-[11px] text-ink">{model}</span>
        </p>
      )}
    </>
  );
}
