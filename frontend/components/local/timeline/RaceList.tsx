"use client";

/**
 * A ranking that moves between steps: each row slides to its new place, its bar grows or shrinks, and a
 * row that's new fades in. The list is always in rank order in the page (screen readers read the ranking
 * as it is now); only the movement is animated, from where each row was drawn (FLIP, ./raceFlip.ts). Only a
 * change of the rows animates, one animation per row at most. With less motion asked for, rows simply
 * appear in their new places.
 *
 * The first row gets the crown and "#1" in words. The user's own row stands out in the accent colour
 * and is named "You" by the caller.
 */

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { CrownIcon } from "../grid/rankScale";
import { animate } from "../map/motion";
import { planFlip, raceKey, type FlipRow, type Remembered } from "./raceFlip";
import { TWEEN_MS } from "./timeline";

/** Cancels an element's running animations (its own, not its children's). */
const stop = (el: Element) => {
  for (const a of (el as HTMLElement).getAnimations?.() ?? []) a.cancel();
};

export interface RaceRow {
  key: string;
  /** The name and any tags. */
  name: ReactNode;
  /** The bar's length, 0–1. */
  value: number;
  /** The number in words, right-aligned ("30 of 52 · #2.1"). */
  valueText: ReactNode;
  you?: boolean;
  /** Controls at the end of the row (Follow). */
  aside?: ReactNode;
}

export function RaceList({
  rows,
  label,
  reduced,
  ranks,
  crown = true,
  compact = false,
}: {
  rows: RaceRow[];
  label: string;
  reduced: boolean;
  /** Rank numbers to show (defaults to 1, 2, 3 …). */
  ranks?: (number | null)[];
  /** The crown and "#1" on the first row (a ranking of businesses); off for lists such as sites. */
  crown?: boolean;
  /** One 28 px line a row: the bar between the name and the number. */
  compact?: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  const before = useRef(new Map<string, Remembered>());
  const key = raceKey(rows);

  // Only when the rows themselves change (a parent re-rendering with the same rows does nothing). Places
  // are read from the layout, not from where a sliding row is drawn, and each row's running animation is
  // cancelled before its next starts: one animation per row, and nothing compounds.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const base = el.getBoundingClientRect().top;
    const items = [...el.querySelectorAll<HTMLElement>("[data-race]")];
    const found = new Map<string, { li: HTMLElement; bar: HTMLElement | null }>();
    const measured: FlipRow[] = items.map((li) => {
      const bar = li.querySelector<HTMLElement>("[data-race-bar]");
      const track = bar?.parentElement?.getBoundingClientRect().width ?? 0;
      found.set(li.dataset.race!, { li, bar });
      return {
        key: li.dataset.race!,
        top: li.offsetTop,
        drawn: li.getBoundingClientRect().top - base,
        value: Number(bar?.dataset.raceBar ?? 0),
        drawnValue: bar && track ? bar.getBoundingClientRect().width / track : 0,
      };
    });
    const { plans, next } = planFlip(measured, before.current);
    before.current = next;
    const ease = "cubic-bezier(.2,.8,.2,1)";
    for (const plan of plans) {
      const { li, bar } = found.get(plan.key)!;
      if (plan.enter || plan.move !== null) {
        stop(li);
        if (plan.enter) animate(li, [{ opacity: 0 }, { opacity: 1 }], { duration: TWEEN_MS, easing: "ease-out" }, reduced);
        else if (plan.move) animate(li, [{ transform: `translateY(${plan.move}px)` }, { transform: "none" }], { duration: TWEEN_MS, easing: ease }, reduced);
      }
      if (plan.bar && bar) {
        stop(bar);
        const [from, to] = plan.bar;
        animate(bar, [{ width: `${Math.max(2, from * 100)}%` }, { width: `${Math.max(2, to * 100)}%` }], { duration: TWEEN_MS, easing: ease }, reduced);
      }
    }
  }, [key, reduced]);

  return (
    <ol ref={list} aria-label={label} className={`relative flex flex-col ${compact ? "gap-0.5" : "gap-2.5"}`}>
      {rows.map((r, i) => {
        const rank = ranks ? ranks[i] : i + 1;
        const mark = (
          <span className="flex w-9 shrink-0 items-center justify-end gap-0.5 text-[11px] text-ink3 tabular-nums">
            {crown && rank === 1 && <CrownIcon />}
            {rank === null || rank === undefined ? "" : <span className={crown && rank === 1 ? "font-semibold text-ink" : ""}>{crown && rank === 1 ? "#1" : rank}</span>}
          </span>
        );
        const bar = (
          <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-sm bg-raise">
            <span data-race-bar={r.value} className="block h-full rounded-sm" style={{ width: `${Math.max(2, Math.round(r.value * 100))}%`, background: r.you ? "var(--acc)" : "var(--s1)" }} />
          </span>
        );
        if (compact) {
          return (
            <li key={r.key} data-race={r.key} className="flex h-7 min-w-0 items-center gap-2">
              {mark}
              <span className="flex w-[42%] min-w-0 shrink-0 items-center gap-1.5">{r.name}</span>
              <span className="min-w-[40px] flex-1">{bar}</span>
              <span className="shrink-0 text-[11px] text-ink2 tabular-nums">{r.valueText}</span>
              {r.aside}
            </li>
          );
        }
        return (
          <li key={r.key} data-race={r.key} className="flex flex-col gap-1">
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                {mark}
                {r.name}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] text-ink2 tabular-nums">{r.valueText}</span>
                {r.aside}
              </span>
            </span>
            <span className="pl-[42px]">{bar}</span>
          </li>
        );
      })}
    </ol>
  );
}
