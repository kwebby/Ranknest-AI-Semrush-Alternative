"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Eye, EyeOff } from "lucide-react";

/**
 * A graph's key — and its switches: each row has an eye that takes that kind off the map. Floats
 * over the top-left of the canvas. The Brain and the internal-links map share it, so a kind reads
 * and hides the same way on both.
 *
 * Open/closed is remembered per graph (`storageKey`): the legend is useful once and then mostly in
 * the way. Until it's been opened or closed once, it starts closed on a small graph.
 */

export interface LegendItem {
  key: string;
  label: string;
  color: string;
  count: number;
  /** The swatch: a dot (default) or a rounded square, for graphs with two families of kinds. */
  shape?: "dot" | "square";
  /** The eye's tooltip while the kind is shown. Default "Hide <label>". */
  hideTitle?: string;
  /** The ring the graph draws round these nodes, if any (GraphNode.ringStyle), shown on the swatch. */
  ring?: "solid" | "dashed" | "dotted";
  /** What the kind means, shown on hover. */
  hint?: string;
}

/** How much of the canvas's left side an open legend covers, for ForceGraph's `insets`. */
export const LEGEND_INSET = 218;
/** How much of the top-left corner a closed one covers, for `insets.top`. */
export const LEGEND_CLOSED = 116;

export function GraphLegend({
  items,
  hidden,
  hiddenCount,
  onToggle,
  onShowAll,
  storageKey,
  footnote,
  maxHeight = "calc(100% - 72px)",
  onOpen,
}: {
  /** Only the kinds this graph has, in display order. */
  items: readonly LegendItem[];
  hidden: ReadonlySet<string>;
  /** Nodes off the map because of `hidden`, knock-ons included. */
  hiddenCount: number;
  onToggle: (key: string) => void;
  onShowAll: () => void;
  storageKey: string;
  /** A quiet line under the rows (what size means, say). */
  footnote?: ReactNode;
  /** Any CSS height. The rows scroll inside it. */
  maxHeight?: string;
  /** Whether it covers part of the graph: called when it opens and closes. */
  onOpen?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const empty = items.length === 0;

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(storageKey);
    } catch {
      /* storage can be unavailable; the size decides */
    }
    const graph = box.current?.parentElement;
    const small = !!graph && (graph.clientHeight < 420 || graph.clientWidth < 760);
    setOpen(saved ? saved !== "closed" : !small);
    // Again when the first kinds arrive: until then nothing is drawn to measure.
  }, [storageKey, empty]);

  const tellOpen = useRef(onOpen);
  useEffect(() => {
    tellOpen.current = onOpen;
  });
  useEffect(() => {
    tellOpen.current?.(open && !empty);
    return () => tellOpen.current?.(false);
  }, [open, empty]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(storageKey, next ? "open" : "closed");
    } catch {
      /* it still applies for this visit */
    }
  };

  // Hidden kinds this graph has — one hidden elsewhere with no row here cannot be counted as
  // hidden here, or the footer reads "0 hidden" with nothing to switch back on.
  const hiddenHere = items.filter((i) => hidden.has(i.key)).length;
  if (empty) return null;

  return (
    <div
      ref={box}
      role="group"
      aria-label="Legend"
      className={`absolute left-2.5 top-2.5 z-10 flex flex-col rounded-lg border border-line2 bg-panel text-xs text-ink ${open ? "w-[208px]" : ""}`}
      style={{ maxHeight }}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex h-9 shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
      >
        Legend
        <span className="flex items-center gap-2">
          {!open && hiddenHere > 0 && <span className="rn-tag">{hiddenHere} hidden</span>}
          <ChevronDown aria-hidden className={`size-3.5 text-ink2 ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && (
        <>
          <ul className="min-h-15 flex-1 overflow-y-auto pb-1.5 pl-3 pr-1.5">
            {items.map((item) => {
              const { key, label, color } = item;
              const off = hidden.has(key);
              return (
                <li key={key} title={item.hint} className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className={`size-2.5 shrink-0 ${item.shape === "square" ? "rounded-[2px]" : "rounded-full"}`}
                    style={{
                      border: `1.5px solid ${color}`,
                      background: off ? "transparent" : color,
                      ...(item.ring ? { outline: `1.5px ${item.ring} ${color}`, outlineOffset: "1.5px" } : {}),
                    }}
                  />
                  <span className={`min-w-0 flex-1 truncate ${off ? "text-ink2 line-through" : ""}`}>{label}</span>
                  <span className="text-[11px] text-ink2">{item.count.toLocaleString()}</span>
                  <button
                    type="button"
                    onClick={() => onToggle(key)}
                    aria-pressed={!off}
                    aria-label={off ? `Show ${label}` : `Hide ${label}`}
                    title={off ? `Show ${label}` : (item.hideTitle ?? `Hide ${label}`)}
                    className="rn-btn rn-btn-quiet rn-btn-icon h-[26px]! w-[26px]!"
                  >
                    {off ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
          {hiddenHere > 0 && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line py-1 pl-3 pr-1.5">
              <span className="text-[11px] text-ink2">{hiddenCount.toLocaleString()} hidden</span>
              <button type="button" onClick={onShowAll} className="rn-btn rn-btn-quiet h-[26px] px-2">
                Show all
              </button>
            </div>
          )}
          {footnote != null && <div className="shrink-0 border-t border-line px-3 py-2 text-[11px] leading-4 text-ink2">{footnote}</div>}
        </>
      )}
    </div>
  );
}
