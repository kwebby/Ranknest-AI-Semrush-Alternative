"use client";

import type { KeyboardEvent } from "react";
import { SiteText } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, PLATFORM_SHORT, type CheckState, type KeywordRow, type VisPlatform } from "@/lib/geo/visibility/types";
import { PlatformIcon, fmt, stateWord } from "./ui";

/**
 * The results table's page of keywords as a grid: the greener the square, the higher AI cites you. Each
 * square says its result too. It's one Tab stop: the arrow keys move around it, and Enter picks.
 */

export interface Cell {
  key: string;
  /** Null for the keyword itself. */
  platform: VisPlatform | null;
}

/** A square's word and colours. Colour is never the only difference. */
export function cellLook(state: CheckState | null | undefined, position: number | null | undefined): { text: string; className: string } {
  if (state === undefined) return { text: "—", className: "border border-transparent text-ink3" };
  if (state === null) return { text: "Wait", className: "border border-dashed border-line2 text-ink2" };
  if (state === 3) {
    const shade = position === 1 ? "bg-(--h4) text-on-acc" : position === 2 ? "bg-(--h3) text-on-acc" : "bg-(--h2) text-ink";
    return { text: position != null ? `#${position}` : "Cited", className: shade };
  }
  if (state === 2) return { text: "Named", className: "bg-(--h1) text-ink" };
  if (state === 1) return { text: "Absent", className: "bg-(--h0) text-ink2" };
  if (state === 0) return { text: "None", className: "border border-dashed border-line2 text-ink2" };
  return { text: state === -1 ? "Failed" : "Skipped", className: state === -1 ? "border border-bad text-ink" : "border border-line2 text-ink2" };
}

const LEGEND: { label: string; swatch: string }[] = [
  { label: "#1", swatch: "bg-(--h4)" },
  { label: "#2", swatch: "bg-(--h3)" },
  { label: "#3 and below", swatch: "bg-(--h2)" },
  { label: "Named, not linked", swatch: "bg-(--h1)" },
  { label: "Absent", swatch: "border border-line2 bg-(--h0)" },
  { label: "None: no AI answer", swatch: "border border-dashed border-line2" },
];

const FOCUS = "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

function move(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const from = (document.activeElement as HTMLElement | null)?.dataset;
  if (from?.r === undefined || from.c === undefined) return;
  const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
  if (!step) return;
  e.preventDefault();
  e.currentTarget.querySelector<HTMLElement>(`[data-r="${Number(from.r) + step[0]}"][data-c="${Number(from.c) + step[1]}"]`)?.focus();
}

export function ResultsMatrix({ rows, platforms, picked, onPick }: { rows: KeywordRow[]; platforms: VisPlatform[]; picked: Cell | null; onPick: (cell: Cell) => void }) {
  const half = Math.ceil(rows.length / 2);
  const blocks = [rows.slice(0, half), rows.slice(half)].filter((b) => b.length);
  const columns = { gridTemplateColumns: `minmax(0, 1fr) repeat(${platforms.length}, 56px)` };
  const states = new Set(rows.flatMap((r) => platforms.map((p) => r.checks[p]?.s)));
  const legend = [
    ...LEGEND,
    ...(states.has(null) ? [{ label: "Wait: no answer back yet", swatch: "border border-dashed border-line2" }] : []),
    ...(states.has(-1) ? [{ label: "Failed", swatch: "border border-bad" }] : []),
    ...(states.has(-2) ? [{ label: "Skipped", swatch: "border border-line2" }] : []),
  ];
  // The square Tab goes to: the one that's picked, or the first keyword.
  const row = rows.findIndex((r) => r.key === picked?.key);
  const entry = { r: Math.max(0, row), c: row < 0 || !picked?.platform ? 0 : platforms.indexOf(picked.platform) + 1 };

  return (
    <div className="text-[11px] leading-4">
      <ul aria-label="What the squares mean" className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-2.5 text-ink2">
        {legend.map((l) => (
          <li key={l.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden className={`size-3.5 rounded-[3px] ${l.swatch}`} />
            {l.label}
          </li>
        ))}
      </ul>
      <div role="group" aria-label="Every keyword on every platform. Use the arrow keys to move." onKeyDown={move} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,400px),1fr))] gap-x-5 gap-y-3 px-3 pt-2.5 pb-4">
        {blocks.map((block, b) => (
          <div key={b} className="flex min-w-0 flex-col gap-[3px]">
            <div className="grid items-start gap-[3px] pb-1 text-center text-ink2" style={columns}>
              <span className="self-end pl-1 text-left">Keyword</span>
              {platforms.map((p) => (
                <span key={p} title={PLATFORM_LABEL[p]} className="flex min-w-0 flex-col items-center gap-0.5">
                  <PlatformIcon platform={p} size={16} />
                  {PLATFORM_SHORT[p]}
                </span>
              ))}
            </div>
            {block.map((r, i) => {
              const at = b * half + i;
              const on = picked?.key === r.key;
              const tab = (c: number) => (at === entry.r && c === entry.c ? 0 : -1);
              return (
                <div key={r.key} className={`grid items-center gap-[3px] rounded-sm ${on ? "bg-tint" : ""}`} style={columns}>
                  <button
                    type="button"
                    data-r={at}
                    data-c={0}
                    tabIndex={tab(0)}
                    aria-pressed={on && !picked?.platform}
                    title={`${fmt(r.impressions)} impressions`}
                    onClick={() => onPick({ key: r.key, platform: null })}
                    className={`min-w-0 rounded-sm px-1 py-[3px] text-left text-xs leading-4 text-ink [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS}`}
                  >
                    <SiteText untrusted>{r.keyword}</SiteText>
                  </button>
                  {platforms.map((p, c) => {
                    const check = r.checks[p];
                    const look = cellLook(check?.s, check?.p);
                    const here = on && picked?.platform === p;
                    const word = check === undefined ? "not checked" : stateWord(check.s, check.p).word;
                    return (
                      <button
                        key={p}
                        type="button"
                        data-r={at}
                        data-c={c + 1}
                        tabIndex={tab(c + 1)}
                        aria-pressed={here}
                        aria-label={`${r.keyword} on ${PLATFORM_LABEL[p]}: ${word}`}
                        title={`${PLATFORM_LABEL[p]}: ${word}`}
                        onClick={() => onPick({ key: r.key, platform: p })}
                        className={`flex h-[26px] items-center justify-center rounded-sm ${look.className} ${here ? "ring-2 ring-ink" : ""} ${FOCUS}`}
                      >
                        {look.text}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
