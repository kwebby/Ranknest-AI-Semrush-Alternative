import { ArrowDown, ArrowUp } from "lucide-react";
import { CHANGE_MEANS, changeText } from "@/lib/domain/change";
import type { DomainKeywordRow, PositionDist } from "@/lib/domain/types";
import { DIST_BANDS } from "./items";
import { heatLevel } from "./positions";

/** The small cells in Competitor Analysis' tables. */

/** "informational" as "Informational". */
export function Intent({ intent }: { intent: string }) {
  if (!intent) return <span className="text-ink3">—</span>;
  return <span className="text-ink2">{intent.charAt(0).toUpperCase() + intent.slice(1)}</span>;
}

/** How a keyword's place changed, as an arrow and words (lib/domain/change). */
export function Moved({ row }: { row: Pick<DomainKeywordRow, "posChange" | "moved"> }) {
  const text = changeText(row);
  if (text === "new") return <span className="rn-tag">New</span>;
  if (!text) return null;
  const up = text.startsWith("up");
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <span title={CHANGE_MEANS} className={`inline-flex items-center gap-0.5 text-[11px] whitespace-nowrap ${up ? "text-acc-ink" : "text-bad"}`}>
      <Arrow aria-hidden className="size-3" />
      {text}
    </span>
  );
}

const HEAT = [
  { label: "1 to 3", level: 4 },
  { label: "4 to 10", level: 3 },
  { label: "11 to 20", level: 2 },
  { label: "21 to 50", level: 1 },
  { label: "51 and below", level: 0 },
];

export function HeatKey() {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink2">
      {HEAT.map((h) => (
        <span key={h.level} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          {/* Outlined, because the palest one is close to the page's own colour. */}
          <span aria-hidden className="h-3 w-4 rounded-[2px] border border-line2" style={{ backgroundColor: `var(--h${h.level})` }} />
          {h.label}
        </span>
      ))}
    </span>
  );
}

/** A position as a heatmap cell. The number is always written in it. */
export function HeatCell({ position }: { position: number | null | undefined }) {
  const level = heatLevel(position);
  return level === null ? (
    // `relative` keeps the hidden text in its cell. Without it, a table in its own box makes the page taller.
    <span title="Not ranking" className="relative flex h-7 min-w-12 items-center justify-center rounded border border-dashed border-line2 text-ink2">
      <span aria-hidden>—</span>
      <span className="sr-only">Not ranking</span>
    </span>
  ) : (
    <span
      className={`flex h-7 min-w-12 items-center justify-center rounded font-medium ${level > 2 ? "text-on-acc" : "text-ink"}`}
      style={{ backgroundColor: `var(--h${level})` }}
    >
      {position}
    </span>
  );
}

/** How many keywords sit in each position band. The details panel lists the numbers. */
export function DistBar({ dist, legend = false }: { dist: PositionDist; legend?: boolean }) {
  const total = DIST_BANDS.reduce((sum, b) => sum + dist[b.key], 0);
  const words = DIST_BANDS.map((b) => `${b.label}: ${dist[b.key].toLocaleString()}`).join(", ");
  return (
    <div className="flex flex-col gap-2.5">
      <div role="img" aria-label={`Keywords by position. ${words}`} title={words} className={`flex w-full gap-px overflow-hidden rounded-sm bg-raise ${legend ? "h-4" : "h-2.5"}`}>
        {DIST_BANDS.map(
          (b) =>
            dist[b.key] > 0 && (
              <span
                key={b.key}
                title={`${b.label}: ${dist[b.key].toLocaleString()}`}
                style={{ width: `${(dist[b.key] / (total || 1)) * 100}%`, backgroundColor: b.color }}
              />
            ),
        )}
      </div>
      {legend && (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {DIST_BANDS.map((b) => (
            <div key={b.key} className="flex items-center gap-1.5">
              <dt className="flex items-center gap-1.5 text-ink2">
                <span aria-hidden className="size-3 rounded-[2px] border border-line2" style={{ backgroundColor: b.color }} />
                {b.label}
              </dt>
              <dd className="font-medium text-ink">{dist[b.key].toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
