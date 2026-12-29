"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { moveBetweenMarks } from "@/components/reports/kit";
import { FillHeight, FullScreenButton, FullView } from "./FullView";
import { cardCls, type MapCard } from "./MapStage";
import { curve, slotTop } from "./maps";

/**
 * The small map above a table: lists side by side, with lines between the items that belong together.
 * A list that's too long scrolls by itself, and the lines follow it. A line that leaves the top or the
 * bottom goes to an item further up or down. Each list is one Tab stop: the arrow keys move in it.
 *
 * The button at its top right opens the same lists over the whole window (./FullView), as tall as the
 * window, with the same items: picking one there picks it on the page too. `note` is said under its title
 * there, such as the map's key.
 */

export interface LinkedItem {
  id: string;
  /** What a screen reader calls it. */
  name: string;
  title?: string;
  on: boolean;
  /** Not part of what's selected. */
  faded?: boolean;
  look?: MapCard["look"];
  pick: () => void;
  children: ReactNode;
}

export interface LinkedList {
  name: string;
  /** Its width, as a grid track. */
  width: string;
  /** How tall each item is. */
  row: number;
  items: LinkedItem[];
  /** The item to keep in view. */
  show?: string | null;
}

/** A line from an item of one list to an item of the next. */
export interface ListLink {
  from: string;
  to: string;
  on: boolean;
}

const GAP = 8;

export function LinkedLists({
  label,
  height,
  between,
  lists,
  links,
  note,
  inFull = false,
}: {
  label: string;
  height: number;
  /** The width of the space the lines cross. */ between: number;
  lists: LinkedList[];
  /** The lines after each list but the last. */ links: ListLink[][];
  note?: ReactNode;
  /** This is the full-screen copy. */
  inFull?: boolean;
}) {
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const [tops, setTops] = useState<number[]>([]);
  const [full, setFull] = useState(false);
  const fullButton = useRef<HTMLButtonElement | null>(null);

  // Brings the selected item into view when it changes, or when its place does.
  const wanted = lists.map((l) => `${l.show ?? ""} ${l.items.findIndex((i) => i.id === l.show)}`).join("|");
  useEffect(() => {
    lists.forEach((list, n) => {
      const el = boxes.current[n];
      const at = list.items.findIndex((i) => i.id === list.show);
      if (!el || at < 0) return;
      const top = slotTop(at, list.items.length, list.row, GAP, height);
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + list.row > el.scrollTop + height) el.scrollTop = top + list.row - height;
    });
  }, [wanted, height]); // eslint-disable-line react-hooks/exhaustive-deps -- `wanted` says what the lists hold

  /** The middle of an item, from the top of what's in view. Null when the list doesn't hold it. */
  const middle = (n: number, id: string): number | null => {
    const list = lists[n];
    const at = list.items.findIndex((i) => i.id === id);
    return at < 0 ? null : slotTop(at, list.items.length, list.row, GAP, height) + list.row / 2 - (tops[n] ?? 0);
  };
  const inView = (y: number) => y >= 0 && y <= height;

  const grid = (
    <div role="group" aria-label={label} className="grid min-w-0 flex-1 px-4 py-3" style={{ gridTemplateColumns: lists.map((l) => l.width).join(` ${between}px `) }}>
      {lists.map((list, n) => {
        const anyOn = list.items.some((i) => i.on);
        const tall = list.items.length * (list.row + GAP) - GAP;
        return (
          <Fragment key={list.name}>
            <div
              ref={(el) => {
                boxes.current[n] = el;
              }}
              role="group"
              aria-label={`${list.name}. Use the arrow keys to move.`}
              onKeyDown={moveBetweenMarks}
              onScroll={(e) => {
                const top = e.currentTarget.scrollTop;
                setTops((was) => (was[n] === top ? was : lists.map((_, i) => (i === n ? top : (was[i] ?? 0)))));
              }}
              className="relative min-w-0 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]"
              style={{ height }}
            >
              <div className="relative" style={{ height: Math.max(height, tall) }}>
                {list.items.map((item, i) => (
                  <button
                    key={item.id}
                    type="button"
                    data-mark
                    tabIndex={item.on || (!anyOn && i === 0) ? 0 : -1}
                    aria-pressed={item.on}
                    aria-label={item.name}
                    title={item.title ?? item.name}
                    onClick={item.pick}
                    className={`absolute inset-x-px flex items-center gap-2 rounded-md px-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${item.faded ? "opacity-60" : ""} ${cardCls(item.on, item.look)}`}
                    style={{ top: slotTop(i, list.items.length, list.row, GAP, height), height: list.row }}
                  >
                    {item.children}
                  </button>
                ))}
              </div>
            </div>
            {n < lists.length - 1 && (
              <svg aria-hidden width={between} height={height} className="block overflow-hidden">
                {[...(links[n] ?? [])]
                  .sort((a, b) => Number(a.on) - Number(b.on))
                  .map((l) => {
                    const y1 = middle(n, l.from);
                    const y2 = middle(n + 1, l.to);
                    if (y1 === null || y2 === null || (!inView(y1) && !inView(y2))) return null;
                    return <path key={`${l.from} ${l.to}`} d={curve(0, y1, between, y2)} fill="none" stroke={l.on ? "var(--acc)" : "var(--line2)"} strokeWidth={l.on ? 2 : 1.5} />;
                  })}
              </svg>
            )}
          </Fragment>
        );
      })}
    </div>
  );
  if (inFull) return grid;
  return (
    <div className="flex min-w-0">
      {grid}
      <div data-map-tools className="shrink-0 pt-3 pr-3">
        <FullScreenButton what="these lists" buttonRef={fullButton} onOpen={() => setFull(true)} />
      </div>
      {full && (
        <FullView title={label} note={note} opener={fullButton} onClose={() => setFull(false)}>
          {/* As tall as the window: the lists' own padding is 24 px. */}
          <FillHeight less={24}>{(tall) => <LinkedLists label={label} height={tall} between={Math.round(between * 1.5)} lists={lists} links={links} inFull />}</FillHeight>
        </FullView>
      )}
    </div>
  );
}
