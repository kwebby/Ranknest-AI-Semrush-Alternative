"use client";

import { useEffect, type CSSProperties, type ReactNode } from "react";
import { X } from "lucide-react";

/**
 * The panel for a graph's selected node.
 *
 * It slides OVER the canvas rather than squeezing it: resizing the canvas would re-frame the whole
 * layout every time the user clicks a node, which is exactly the jolt a living map should not
 * have. Escape closes it (a search box that swallows Escape keeps it open).
 *
 * `show` is separate from `open` so the caller can keep the last node rendered while the panel
 * slides out, instead of emptying it first. It slides by its position, not with a transform, which
 * would trap any dialog opened inside it.
 */

/** Its width, and how much of the canvas's right side it covers, for ForceGraph's `insets`. */
export const DRAWER_WIDTH = 340;
export const DRAWER_INSET = DRAWER_WIDTH + 10;

export function GraphDrawer({
  open,
  show,
  label,
  color,
  badge,
  actions,
  bottom = 10,
  docked = false,
  onClose,
  children,
}: {
  open: boolean;
  /** Render the content (the last node stays while it slides out). */
  show: boolean;
  /** The panel's accessible name ("Node details"). */
  label: string;
  /** The node's colour: the line along the top and its mark. */
  color: string;
  badge?: { label: string; shape?: "dot" | "square" } | null;
  /** Small buttons beside Close. */
  actions?: ReactNode;
  /** How far it stays above the bottom edge, in px (the animation bar's room). */
  bottom?: number;
  /** Beside a list instead of over the map: full height, against the right edge. */
  docked?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // A search box that used this Escape (to close its list or clear its text) marks it handled.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const edge = docked ? -1 : 10;
  const place: CSSProperties = {
    top: edge,
    bottom: docked ? -1 : bottom,
    right: open ? edge : -DRAWER_INSET - 20,
    width: docked ? `min(${DRAWER_WIDTH + 1}px, 46%)` : `min(${DRAWER_WIDTH}px, calc(100% - 20px))`,
    boxShadow: docked ? undefined : "var(--shadow)",
  };
  return (
    <aside
      aria-label={label}
      aria-hidden={!open}
      inert={!open}
      style={place}
      className={`absolute z-20 flex flex-col overflow-hidden border border-line2 bg-panel text-xs text-ink transition-[right] duration-250 ease-out motion-reduce:transition-none ${
        docked ? "" : "rounded-lg"
      } ${open ? "" : "pointer-events-none"}`}
    >
      {show && (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 py-2 pl-4 pr-2" style={{ boxShadow: `inset 0 2px 0 ${color}` }}>
            <span className="flex min-w-0 items-center gap-2 font-medium">
              {badge && (
                <>
                  <span aria-hidden className={`size-2.5 shrink-0 ${badge.shape === "square" ? "rounded-[2px]" : "rounded-full"}`} style={{ background: color }} />
                  <span className="truncate">{badge.label}</span>
                </>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-0.5">
              {actions}
              <button type="button" onClick={onClose} aria-label="Close details" title="Close details" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
                <X aria-hidden />
              </button>
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </>
      )}
    </aside>
  );
}

/** One fact about a node ("First seen", "Links in"). Put them in a <dl>. */
export function GraphFact({ label, value, title }: { label: ReactNode; value: ReactNode; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-[11px] leading-4 text-ink2">{label}</dt>
      <dd className="truncate font-medium text-ink">{value}</dd>
    </div>
  );
}
