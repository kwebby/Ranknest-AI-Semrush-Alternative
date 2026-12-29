"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Pencil, X } from "lucide-react";
import { FOCUS } from "@/components/carousels/parts";
import { CUSTOM_ICON, iconFor } from "./icons";
import type { Choice } from "@/lib/thumbs/types";

/**
 * A dropdown whose options have icons, and whose last option, "Custom…", lets you type your own.
 *
 * It isn't a native `datalist`. In several browsers, that shows no options until you type, so users
 * said the dropdowns didn't work.
 *
 * A custom value is a real choice: it's saved, sent to the model word for word, and shown as selected
 * the next time the list opens.
 *
 * Keyboard: Enter, Space or an arrow key opens it on the current choice. The arrow keys, Home and End
 * move, Enter picks, and Escape goes back.
 */
export function OptionSelect({
  label,
  value,
  onChange,
  options,
  placeholder = "Choose…",
  customLabel = "Custom…",
}: {
  /** The field's name, for screen readers. */
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Choice[];
  placeholder?: string;
  customLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [customising, setCustomising] = useState(false);
  const [draft, setDraft] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  const known = options.find((o) => o.v === value);
  // Anything not in the list is the user's own words, and must still display as chosen.
  const isCustom = !!value && !known;

  const close = (refocus: boolean) => {
    setOpen(false);
    setCustomising(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) {
        setOpen(false);
        setCustomising(false);
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  // Start on the current choice, and bring the whole list into view.
  useEffect(() => {
    if (!open || customising) return;
    const items = list.current?.querySelectorAll<HTMLElement>("[role=option]");
    const start = list.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? items?.[0];
    list.current?.scrollIntoView({ block: "nearest" });
    start?.focus({ preventScroll: true });
    start?.scrollIntoView({ block: "nearest" });
  }, [open, customising]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.target === button.current) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (customising) setCustomising(false);
      else close(true);
      return;
    }
    if (customising) return;
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const from = items.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown" ? Math.min(items.length - 1, from + 1)
      : e.key === "ArrowUp" ? Math.max(0, from - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? items.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to]?.focus();
  };

  const commit = () => {
    const v = draft.trim();
    if (v) onChange(v);
    setDraft("");
    close(true);
  };

  const Icon = isCustom ? CUSTOM_ICON : iconFor(value);
  const shown = known?.l ?? (value || placeholder);

  return (
    <div ref={wrap} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open && !customising ? listId : undefined}
        aria-label={`${label}: ${shown}${isCustom ? ", custom" : ""}`}
        onClick={() => (open ? close(false) : setOpen(true))}
        className={`rn-in flex cursor-pointer items-center gap-2 text-left ${FOCUS}`}
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-ink2" />
        <span className={`min-w-0 flex-1 truncate ${value ? "" : "text-ink3"}`}>{shown}</span>
        {isCustom && <span className="rn-tag shrink-0 !leading-4">Custom</span>}
        <ChevronDown aria-hidden className={`size-3.5 shrink-0 text-ink3 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="rn-pop absolute top-full right-0 left-0 z-30 mt-1 min-w-52">
          {customising ? (
            <div className="flex flex-col gap-1.5 p-1">
              <div className="flex gap-1.5">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commit();
                    }
                  }}
                  autoFocus
                  aria-label={`${label}, in your own words`}
                  placeholder="Describe it in your own words"
                  className="rn-in min-w-0 flex-1"
                />
                <button type="button" onClick={commit} disabled={!draft.trim()} className="rn-btn rn-btn-pri">
                  Use
                </button>
                <button type="button" onClick={() => setCustomising(false)} aria-label="Back to the list" title="Back to the list" className="rn-btn rn-btn-quiet rn-btn-icon">
                  <X aria-hidden />
                </button>
              </div>
              <p className="text-[11px] leading-4 text-ink2">Sent to the model word for word.</p>
            </div>
          ) : (
            <div ref={list} id={listId} role="listbox" aria-label={label} className="max-h-64 overflow-y-auto">
              {options.map((o) => {
                const active = o.v === value;
                const OptionIcon = iconFor(o.v);
                return (
                  <button
                    key={o.v}
                    type="button"
                    role="option"
                    aria-selected={active}
                    tabIndex={-1}
                    onClick={() => {
                      onChange(o.v);
                      close(true);
                    }}
                    className={`rn-pop-item ${active ? "font-medium text-acc-ink" : ""}`}
                  >
                    <OptionIcon aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{o.l}</span>
                    {active && <Check aria-hidden />}
                  </button>
                );
              })}
              <button
                type="button"
                role="option"
                aria-selected={isCustom}
                tabIndex={-1}
                onClick={() => {
                  setDraft(isCustom ? value : "");
                  setCustomising(true);
                }}
                className={`rn-pop-item ${isCustom ? "font-medium text-acc-ink" : ""}`}
              >
                <Pencil aria-hidden />
                <span className="min-w-0 flex-1 truncate">{isCustom ? value : customLabel}</span>
                {isCustom && <Check aria-hidden />}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Chips you can switch on and off, and a field for adding your own. */
export function ChipMultiSelect({
  label,
  selected,
  options,
  onChange,
  placeholder,
}: {
  /** The group's name, for screen readers. */
  label: string;
  selected: string[];
  options: Choice[];
  onChange: (next: string[]) => void;
  placeholder: string;
}) {
  const [draft, setDraft] = useState("");
  const toggle = (v: string) =>
    onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);

  const add = () => {
    const v = draft.trim();
    if (v && !selected.includes(v)) onChange([...selected, v]);
    setDraft("");
  };

  const extras = selected.filter((s) => !options.some((o) => o.v === s));

  return (
    <>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const Icon = iconFor(o.v);
          return (
            <button key={o.v} type="button" aria-pressed={selected.includes(o.v)} onClick={() => toggle(o.v)} title={o.v} className={`rn-chip ${FOCUS}`}>
              <Icon aria-hidden /> {o.l}
            </button>
          );
        })}
        {extras.map((v) => (
          <button key={v} type="button" aria-pressed="true" title="Click to remove" onClick={() => toggle(v)} className={`rn-chip max-w-full ${FOCUS}`}>
            <CUSTOM_ICON aria-hidden />
            <span className="truncate">{v}</span>
            <X aria-hidden />
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          aria-label={`Add your own to ${label.toLowerCase()}`}
          placeholder={placeholder}
          className="rn-in min-w-0 flex-1"
        />
        <button type="button" onClick={add} disabled={!draft.trim()} className="rn-btn">
          Add
        </button>
      </div>
    </>
  );
}
