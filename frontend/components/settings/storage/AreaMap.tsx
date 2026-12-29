"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Undo2 } from "lucide-react";
import { formatBytes, type StorageArea, type StorageAreaId } from "@/lib/backup/types";
import { Button } from "../ui";
import { splitSmall, squarify } from "./treemap";

/** What cleanup can do for an area, in the words the map, its key and the side panel use. */
export const CAN_CLEAR: Record<StorageArea["reclaimable"], { word: string; fill: string }> = {
  yes: { word: "Can be cleared", fill: "var(--h2)" },
  partly: { word: "Partly", fill: "var(--h1)" },
  no: { word: "Kept", fill: "var(--raise)" },
};

type Tile = { kind: "area"; area: StorageArea } | { kind: "small"; areas: StorageArea[]; bytes: number };

/** The smallest share of the map a box is drawn at, so it can always be read and clicked. */
const MIN_DRAWN = 0.045;

/**
 * Every area as a box whose size matches the space it uses. The smallest share one box, which opens
 * into a map of their own. Picking an area shows what can be cleared from it in the side panel.
 */
export function AreaMap({
  areas,
  totalBytes,
  selected,
  onSelect,
}: {
  areas: StorageArea[];
  totalBytes: number;
  selected: StorageAreaId | null;
  onSelect: (id: StorageAreaId) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const { large, small } = useMemo(() => splitSmall(areas), [areas]);
  const smallBytes = small.reduce((n, a) => n + a.bytes, 0);
  const inside = open && small.length > 0;

  const boxes = useMemo(() => {
    const tiles: Tile[] = inside
      ? small.map((area) => ({ kind: "area", area }))
      : [...large.map((area): Tile => ({ kind: "area", area })), ...(small.length ? [{ kind: "small" as const, areas: small, bytes: smallBytes }] : [])];
    const bytes = (t: Tile) => (t.kind === "area" ? t.area.bytes : t.bytes);
    const least = tiles.reduce((n, t) => n + bytes(t), 0) * MIN_DRAWN;
    return squarify(tiles, (t) => Math.max(bytes(t), least), room.w, room.h);
  }, [inside, large, small, smallBytes, room]);

  const toggle = (next: boolean) => {
    setOpen(next);
    // The button that did this is gone, so move on to the one that undoes it.
    if (next) setTimeout(() => back.current?.focus(), 0);
    else setTimeout(() => box.current?.querySelector<HTMLElement>("[data-small]")?.focus(), 0);
  };

  return (
    <section aria-labelledby="storage-map-title" className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id="storage-map-title" className="text-[13px] font-semibold leading-5 text-ink">
            {inside ? `${small.length} smaller areas, ${formatBytes(smallBytes)}` : "What's using space"}
          </h2>
          <p className="text-[11px] leading-4 text-ink2">
            Click an area to see what you can clear from it.{inside && " The smallest ones are drawn larger so you can read them."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
            {(["yes", "partly", "no"] as const).map((can) => (
              <li key={can} className="flex items-center gap-1.5">
                <span aria-hidden className="size-[9px] rounded-sm ring-1 ring-line2" style={{ background: CAN_CLEAR[can].fill }} />
                {CAN_CLEAR[can].word}
              </li>
            ))}
          </ul>
          {inside && (
            <button ref={back} type="button" onClick={() => toggle(false)} className="rn-btn">
              <Undo2 aria-hidden /> Back to all areas
            </button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 p-2.5">
        <div
          ref={box}
          role="group"
          aria-label={`RanknestAI data by area, ${formatBytes(totalBytes)} in total`}
          className="relative h-full min-h-[200px] w-full"
        >
          {boxes.map(({ item, x, y, w, h }) => {
            const one = item.kind === "area" ? item.area : null;
            const on = one ? selected === one.id : small.some((a) => a.id === selected);
            const name = one ? one.label : `${small.length} smaller areas`;
            const size = formatBytes(one ? one.bytes : smallBytes);
            const can = one ? CAN_CLEAR[one.reclaimable].word : "Open to see each one";
            return (
              <button
                key={one ? one.id : "small"}
                type="button"
                data-small={one ? undefined : ""}
                aria-pressed={one ? on : undefined}
                aria-label={`${name}, ${size}. ${can}.`}
                title={`${name}, ${size}. ${can}.`}
                onClick={() => (one ? onSelect(one.id) : toggle(true))}
                className="group absolute cursor-pointer p-0.5 text-left text-ink focus:outline-none"
                style={{ left: x, top: y, width: w, height: h }}
              >
                <span
                  className={`flex h-full flex-col overflow-hidden rounded border-2 text-xs leading-4 group-focus-visible:outline-2 group-focus-visible:outline-acc ${
                    on ? "border-ink" : "border-transparent group-hover:border-ink3"
                  } ${h > 60 && w > 90 ? "p-2" : "px-1 py-0.5"}`}
                  style={{ background: one ? CAN_CLEAR[one.reclaimable].fill : "var(--sunk)", boxShadow: one ? undefined : "inset 0 0 0 1px var(--line2)" }}
                >
                  <span className={`font-medium ${h > 60 && w > 60 ? "line-clamp-2" : "truncate"}`}>{name}</span>
                  {h > 34 && <span className="truncate text-[11px]">{size}</span>}
                  {h > 84 && w > 90 && <span className="mt-auto truncate text-[11px]">{can}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
