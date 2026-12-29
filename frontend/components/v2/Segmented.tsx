"use client";

import { useRef, type KeyboardEvent } from "react";
import type { Choice } from "./shell/pageTools";

export type SegmentedOption<V extends string = string> = Choice<V>;

/** Outer height: sm is 28 px, md is 32 px, and lg is 36 px (the toolbar's). */
const BOX = { sm: "p-0.5", md: "p-[3px]", lg: "p-[3px]" } as const;
const BUTTON = { sm: "h-6 px-2", md: "h-[26px] px-2.5", lg: "h-[30px] min-w-8 px-[9px]" } as const;

/**
 * The design's segmented control: a few choices, with one always selected.
 *
 *   <Segmented label="Period" options={[{ value: "7d", label: "7 days" }, { value: "28d", label: "28 days" }]}
 *     value={period} onChange={setPeriod} />
 *
 * `label` names the group for screen readers. Tab goes to the selected choice, the arrow keys, Home
 * and End pick another, and disabled choices are skipped.
 */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  label,
  size = "md",
  className = "",
}: {
  options: readonly SegmentedOption<V>[];
  value: V | null | undefined;
  onChange: (value: V) => void;
  label: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const buttons = useRef(new Map<V, HTMLButtonElement>());
  const enabled = options.filter((o) => !o.disabled);
  // The one Tab goes to: the selected choice, or the first when there's none.
  const entry = (enabled.find((o) => o.value === value) ?? enabled[0])?.value;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !enabled.length) return;
    const from = enabled.findIndex((o) => buttons.current.get(o.value) === document.activeElement);
    const last = enabled.length - 1;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? (from >= last ? 0 : from + 1)
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (from <= 0 ? last : from - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next = enabled[to].value;
    buttons.current.get(next)?.focus();
    if (next !== value) onChange(next);
  };

  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={`inline-flex max-w-full gap-0.5 rounded-lg bg-line ${BOX[size]} ${className}`}>
      {options.map((o) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            ref={(el) => {
              if (el) buttons.current.set(o.value, el);
              else buttons.current.delete(o.value);
            }}
            type="button"
            role="radio"
            aria-checked={on}
            // The toolbar hides labels when there's no room, so the name must not depend on them.
            aria-label={Icon ? o.label : undefined}
            title={o.title ?? (Icon ? o.label : undefined)}
            disabled={o.disabled}
            tabIndex={o.value === entry ? 0 : -1}
            onClick={() => {
              if (!on) onChange(o.value);
            }}
            className={`inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[size]} ${on ? "bg-panel text-acc-ink" : "text-ink2 enabled:hover:text-ink"}`}
          >
            {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
            <span data-seg-label={Icon ? "" : undefined} className="truncate">
              {o.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
