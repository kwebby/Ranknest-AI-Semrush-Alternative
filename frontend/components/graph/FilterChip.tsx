"use client";

import type { ReactNode } from "react";

/**
 * The chip row under a graph's search: "All" and one chip per kind, each with its colour and
 * count. Shared by the Brain (chips choose which kinds load) and the internal-links map (chips
 * light kinds up), so the row looks and behaves the same on both.
 */

/** The row: one line that scrolls sideways. */
export function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto p-0.5">
      {children}
    </div>
  );
}

export function FilterChip({
  label,
  color,
  shape = "dot",
  count,
  on,
  onToggle,
  title,
}: {
  label: string;
  color: string;
  /** The mark, as the graph draws this kind. */
  shape?: "dot" | "square";
  count: number;
  on: boolean;
  onToggle: () => void;
  title?: string;
}) {
  return (
    <button type="button" aria-pressed={on} onClick={onToggle} title={title} className="rn-chip shrink-0">
      <span aria-hidden className={`size-2 shrink-0 ${shape === "square" ? "rounded-[2px]" : "rounded-full"}`} style={{ background: color }} />
      {label}
      <span className={on ? "text-ink2" : "text-ink3"}>{count.toLocaleString()}</span>
    </button>
  );
}

/** The "All" chip that leads the row: on while no kind is picked; clicking it clears the picks. */
export function AllChip({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="rn-chip shrink-0">
      All
    </button>
  );
}

/** The small word that groups chips ("Activity", "Problems"). */
export function ChipGroupLabel({ children }: { children: string }) {
  return <span className="shrink-0 pl-1.5 pr-0.5 text-[11px] text-ink3">{children}</span>;
}
