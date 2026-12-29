"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LINK_KIND_META, linkKindColor } from "@/components/internal-links/linkmap/palette";
import { pathOf, type LinkMapKind, type LinkMapModel, type LinkScope } from "@/lib/internal-links/linkmap";
import type { IlSuggestion } from "@/lib/internal-links/types";
import { BOX_H, COLUMN_STEP, layoutClicks, wire, wiresAlong, wiresOf } from "./clicks";

/**
 * The Clicks view: the same pages as the map, in a column for each click from the homepage, with
 * orphans apart. Picking a page draws all of its links, and its suggested ones dashed. Every page
 * is a button, so it works from the keyboard. It scrolls both ways.
 */
export function ClickMap({
  model,
  scope,
  hidden,
  selected,
  path,
  lit,
  suggestions,
  onSelect,
}: {
  model: LinkMapModel;
  scope: LinkScope;
  hidden: ReadonlySet<LinkMapKind>;
  selected: string | null;
  /** The path from the homepage, while it's shown. */
  path: readonly string[] | null;
  /** The pages the toolbar lights. The rest fade. */
  lit: ReadonlySet<string> | null;
  suggestions: readonly IlSuggestion[];
  onSelect: (url: string) => void;
}) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  useEffect(() => setLimits({}), [model]);
  const pins = useMemo(() => [...(selected ? [selected] : []), ...(path ?? [])], [selected, path]);
  const layout = useMemo(() => layoutClicks(model, { scope, hidden, limits, pins }), [model, scope, hidden, limits, pins]);

  const chosen = selected && layout.boxes.has(selected) ? selected : null;
  const strong = useMemo(
    () => (path ? wiresAlong(layout, path) : chosen ? wiresOf(model, layout, chosen, scope) : []),
    [path, layout, chosen, model, scope],
  );
  const tips = useMemo(() => {
    const to = chosen && !path ? layout.boxes.get(chosen) : undefined;
    if (!to) return [];
    const seen = new Set<string>();
    return suggestions.flatMap((s) => {
      const from = s.targetUrl === chosen ? layout.boxes.get(s.sourceUrl) : undefined;
      if (!from || from === to || seen.has(s.sourceUrl)) return [];
      seen.add(s.sourceUrl);
      return [wire(from, to)];
    });
  }, [chosen, path, layout, suggestions]);
  const on = useMemo(() => new Set(strong.map((w) => `${w.source}\n${w.target}`)), [strong]);
  const near = useMemo(() => new Set(strong.flatMap((w) => [w.source, w.target])), [strong]);

  // Picked somewhere else (the search, the table, the panel): bring its box into view.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chosen) box.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen]);

  return (
    <div ref={box} className="absolute inset-0 flex flex-col">
      <p className="shrink-0 border-b border-line bg-panel px-4 py-1.5 text-[11px] leading-4 text-ink2">
        {layout.mode === "all" ? "Lines run from the linking page to the page it links to." : "Each line is the first link that reaches a page. Select a page to see all its links."}
        {" Dashed lines are suggested links."}
      </p>
      {/* Room above a box scrolled into view, so its column heading comes with it. */}
      <div className="min-h-0 flex-1 scroll-p-4 scroll-pt-16 overflow-auto p-4">
        <div className="relative text-xs" style={{ width: layout.width, height: layout.height }}>
          {layout.columns.map((c) => (
            <div key={c.key}>
              {c.island && (
                <div
                  aria-hidden
                  className={`absolute rounded-lg border bg-sunk ${c.key === "orphan" ? "border-dashed border-ink3" : "border-line2"}`}
                  style={{ left: c.x, top: c.island.y, width: c.w, height: c.island.h }}
                />
              )}
              <h3 className="absolute flex items-baseline gap-1.5 truncate text-[11px] font-medium text-ink2" style={{ left: c.x + (c.island ? 10 : 0), top: (c.island?.y ?? 0) + (c.island ? 8 : 4), maxWidth: c.w }}>
                {c.label}
                {c.key !== "0" && <span className="font-normal">{c.total.toLocaleString()}</span>}
              </h3>
            </div>
          ))}
          <svg aria-hidden width={layout.width} height={layout.height} className="pointer-events-none absolute inset-0 overflow-visible" fill="none">
            {layout.wires.map((w) =>
              on.has(`${w.source}\n${w.target}`) ? null : (
                <path
                  key={`${w.source}\n${w.target}`}
                  d={w.d}
                  stroke="var(--line2)"
                  strokeWidth={1.2}
                  opacity={lit && !(lit.has(w.source) && lit.has(w.target)) ? 0.25 : strong.length ? 0.5 : 1}
                />
              ),
            )}
            {tips.map((d) => (
              <path key={d} d={d} stroke="var(--acc)" strokeWidth={1.6} strokeDasharray="5 4" />
            ))}
            {strong.map((w) => (
              <path key={`${w.source}\n${w.target}`} d={w.d} stroke="var(--acc)" strokeWidth={1.8} />
            ))}
          </svg>
          {[...layout.boxes.values()].map((b) => {
            const { page, kind } = model.pages.get(b.url)!;
            const meta = LINK_KIND_META[kind];
            const plain = kind === "page" || kind === "home";
            const picked = b.url === selected;
            const faded = !!lit && !lit.has(b.url) && !picked && !near.has(b.url);
            return (
              <button
                key={b.url}
                type="button"
                aria-pressed={picked}
                title={b.url}
                onClick={() => onSelect(b.url)}
                className={`absolute flex cursor-pointer flex-col justify-center rounded-lg border px-2.5 text-left leading-4 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${
                  picked ? "z-[5] border-acc bg-tint" : near.has(b.url) ? "border-acc bg-panel" : faded ? "border-line bg-bg" : "border-line2 bg-panel hover:bg-raise"
                } ${kind === "orphan" && !picked ? "border-dashed" : ""}`}
                style={{ left: b.x, top: b.y, width: b.w, height: BOX_H }}
              >
                <span className={`max-w-full truncate ${faded ? "text-ink3" : "font-medium"}`}>{kind === "home" ? "Homepage" : pathOf(b.url)}</span>
                <span className="flex max-w-full items-center gap-1.5 text-[11px] text-ink2">
                  {!plain && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: faded ? "var(--line2)" : linkKindColor(kind) }} />}
                  <span className="truncate">
                    {plain ? "" : `${meta.label}, `}
                    {page.inlinksContextual.toLocaleString()} in, {page.outlinks.toLocaleString()} out
                  </span>
                </span>
              </button>
            );
          })}
          {layout.columns
            .filter((c) => c.shown < c.total)
            .map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setLimits((l) => ({ ...l, [c.key]: (l[c.key] ?? COLUMN_STEP) + COLUMN_STEP }))}
                className="rn-btn rn-btn-sm absolute bg-panel hover:bg-raise"
                style={{ left: c.x + (c.island ? 10 : 0), top: c.moreY, width: c.w - (c.island ? 20 : 0) }}
              >
                Show more ({(c.total - c.shown).toLocaleString()} left)
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
