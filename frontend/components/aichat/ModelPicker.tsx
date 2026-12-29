"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, RefreshCw } from "lucide-react";
import { useRoomAbove } from "./roomAbove";
import type { ChatModel } from "./types";

/**
 * Model dropdown. The list is whatever the configured provider currently
 * returns (OpenRouter or OpenAI), so it is searchable and capped at 80 rows.
 *
 * `up` flips the panel above the trigger — the composer sits at the bottom of
 * the pane and would otherwise open off-screen.
 *
 * Escape closes it and gives focus back, and so does picking a model.
 */

/** "anthropic/claude-sonnet-4" → "claude-sonnet-4" */
const shortModel = (id: string) => id.split("/").pop() ?? id;

export function ModelPicker({
  model,
  models,
  loading,
  onChange,
  onRefresh,
  compact,
  up,
}: {
  model: string;
  models: ChatModel[];
  loading: boolean;
  onChange: (id: string) => void;
  onRefresh: () => void;
  compact?: boolean;
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [menu, room] = useRoomAbove(260, 96);
  const active = models.find((m) => m.id === model);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const q = query.toLowerCase();
  const visible = (
    q ? models.filter((m) => m.id.toLowerCase().includes(q) || (m.label ?? "").toLowerCase().includes(q)) : models
  ).slice(0, 80);
  // A plan's models carry a label ("Plan default (GPT-5.6 Sol)", "Sonnet"); a key's are shown by id.
  const labelOf = (m: ChatModel | undefined, id: string) => m?.label || shortModel(id);

  const name = model ? labelOf(active, model) : "Select model";
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div
      ref={ref}
      className="relative min-w-0"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        // The mini chat would minimise on it.
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        onClick={() => {
          setQuery("");
          setOpen((o) => !o);
        }}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Model: ${name}`}
        title={model || undefined}
        className={`rn-btn max-w-full gap-1.5 px-2 ${up ? "rn-btn-quiet" : ""} ${compact ? "rn-btn-sm" : ""}`}
      >
        <Cpu aria-hidden />
        <span className={`truncate ${compact ? "max-w-[104px]" : "max-w-[160px]"}`}>{name}</span>
        {active?.reasoning && !compact && <span className="font-normal text-ink3">thinking</span>}
        <ChevronDown className="size-3!" aria-hidden />
      </button>

      {open && (
        <div
          ref={up ? menu : undefined}
          role="group"
          aria-label="Models"
          className={`rn-pop absolute z-50 w-[290px] max-w-[min(290px,calc(100vw-48px))] gap-0 overflow-hidden p-0 ${up ? "bottom-full mb-2" : "mt-2"} ${compact ? "right-[-34px]" : "left-0"}`}
        >
          <div className="border-b border-line px-2.5 pt-2.5 pb-1">
            <input autoFocus type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models…" aria-label="Search models" className="rn-in" />
            <button type="button" onClick={onRefresh} className="mt-1 flex min-h-7 cursor-pointer items-center gap-1.5 rounded px-0.5 text-[11px] text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:outline-acc">
              <RefreshCw className={`size-3 ${loading ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden /> {loading ? "Loading…" : "Live from provider · refresh"}
            </button>
          </div>

          <div style={{ maxHeight: up ? room : 260 }} className="overflow-y-auto p-1.5">
            {visible.length === 0 && <div className="px-2 py-5 text-center text-xs text-ink2">{loading ? "Loading models…" : "No models."}</div>}
            {visible.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={m.id === model}
                onClick={() => {
                  onChange(m.id);
                  close();
                }}
                className="rn-pop-item"
              >
                <span className={`min-w-0 truncate ${m.id === model ? "font-medium" : ""}`}>{labelOf(m, m.id)}</span>
                {m.reasoning && <span className="shrink-0 text-[11px] text-ink2">reason</span>}
                {m.id === model && <Check className="ml-auto text-acc-ink" aria-hidden />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
