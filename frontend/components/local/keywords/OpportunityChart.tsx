"use client";

/**
 * The opportunity map: each keyword gap as a dot, difficulty across, monthly searches up (log scale),
 * size by score. Top-left is the easy, wanted ground. Two series: keywords they rank for and you don't,
 * and keywords where you're past page 1. Hover shows the numbers; a click picks the row in the table.
 *
 * Between two checks (the timeline), `from` is the check before and `t` runs 0 → 1: a keyword in both moves
 * to its new place and size, a gap that closed fades out where it was (a dashed ring), and a new gap grows
 * in. The axes cover both checks while that happens. With less motion asked for, `t` is 1 at once.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { placeLabels } from "@/lib/local/gaps/chart";
import type { Opportunity } from "@/lib/local/gaps/types";

/** Shorter in a short window (760 px tall or less), so the table starts on the first screen too. */
const TALL = 200;
const SHORT = 160;

function useShortWindow(): boolean {
  const [short, setShort] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-height: 760px)");
    const update = () => setShort(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return short;
}
const PAD = { left: 48, right: 16, top: 28, bottom: 34 };
/** The most dots drawn: the best by score. The table has every keyword. */
export const CHART_MAX = 80;
const LABELS = 5;

const SERIES = {
  missing: { color: "var(--s1)", label: "They rank, you don't" },
  behind: { color: "var(--s2)", label: "You're past page 1" },
} as const;

const compact = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

const fold = (k: string): string => k.toLowerCase().replace(/\s+/g, " ").trim();
const mixN = (a: number, b: number, t: number): number => a + (b - a) * t;

export function OpportunityChart({
  rows,
  selected,
  onSelect,
  caption,
  from = null,
  t = 1,
}: {
  rows: Opportunity[];
  selected: string | null;
  onSelect: (keyword: string) => void;
  caption: string;
  /** The check before's rows (same filters), while moving from it. */
  from?: Opportunity[] | null;
  /** How far the move is, 0 → 1. */
  t?: number;
}) {
  const [hover, setHover] = useState<Opportunity | null>(null);
  const H = useShortWindow() ? SHORT : TALL;
  // Drawn at the box's own width, so text stays its size and the hover card sits on its dot.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const drawn = rows.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(320, Math.round(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);
  const dots = useMemo(() => rows.slice(0, CHART_MAX), [rows]);
  const before = useMemo(() => (from ? from.slice(0, CHART_MAX) : []), [from]);
  const moving = !!from && t < 1;
  const scale = useMemo(() => {
    // Both checks' dots while moving between them, so nothing jumps off the axes half way.
    const all = [...dots, ...before];
    const vols = all.map((d) => Math.max(10, d.volume));
    const lo = Math.floor(Math.log10(Math.min(...vols)));
    const hi = Math.max(lo + 1, Math.log10(Math.max(...vols, 100)) + 0.05);
    const top = Math.max(1, ...all.map((d) => d.score));
    const ticks: number[] = [];
    for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) ticks.push(10 ** e);
    return {
      x: (kd: number | null) => PAD.left + ((kd ?? 50) / 100) * (W - PAD.left - PAD.right),
      y: (v: number) => H - PAD.bottom - ((Math.log10(Math.max(10, v)) - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom),
      r: (s: number) => 3 + Math.sqrt(s / top) * 9,
      ticks,
    };
  }, [dots, before, W, H]);

  if (!dots.length && !before.length) return null;
  // Where each dot is drawn, part way from the check before: [x, y, r, opacity].
  const was = new Map(before.map((d) => [fold(d.keyword), d]));
  const now = new Set(dots.map((d) => fold(d.keyword)));
  const place = (d: Opportunity): [number, number, number, number] => {
    const x = scale.x(d.kd), y = scale.y(d.volume), r = scale.r(d.score);
    const p = moving ? was.get(fold(d.keyword)) : undefined;
    if (!moving) return [x, y, r, 1];
    if (!p) return [x, y, r * t, t];
    return [mixN(scale.x(p.kd), x, t), mixN(scale.y(p.volume), y, t), mixN(scale.r(p.score), r, t), 1];
  };
  const closing = moving ? before.filter((d) => !now.has(fold(d.keyword))) : [];
  const labels = placeLabels(
    dots.map((d) => ({ item: d, x: scale.x(d.kd), y: scale.y(d.volume), r: scale.r(d.score), text: d.keyword.length > 28 ? `${d.keyword.slice(0, 27)}…` : d.keyword })),
    { max: LABELS, left: PAD.left, right: W - PAD.right, top: 14, bottom: H - PAD.bottom },
  );
  const shown = hover ?? dots.find((d) => d.keyword === selected) ?? null;
  const tip = shown ? { left: Math.min(W - 130, Math.max(130, scale.x(shown.kd))), top: scale.y(shown.volume) - scale.r(shown.score) } : null;
  const kinds = (Object.keys(SERIES) as (keyof typeof SERIES)[]).filter((k) => dots.some((d) => d.kind === k));
  const anyClosed = closing.length > 0;

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-[11px] text-ink2">
          {caption} <span className="[@media(max-height:760px)]:hidden">Bigger dot, higher score. Up and to the left: wanted and easier.</span>
        </figcaption>
        <ul className="flex flex-wrap gap-3 text-[11px] text-ink2" aria-label="Legend">
          {kinds.map((k) => (
            <li key={k} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: SERIES[k].color }} />
              {SERIES[k].label}
            </li>
          ))}
          {anyClosed && (
            <li className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-full border-[1.5px] border-dashed border-ok" />
              Closed
            </li>
          )}
        </ul>
      </div>
      <div ref={box} className="relative">
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          className="block max-w-full"
          role="img"
          aria-label={`Keyword gaps by difficulty and monthly searches. Best by score: ${dots
            .slice(0, LABELS)
            .map((d) => `${d.keyword}, ${d.volume} searches, difficulty ${d.kd ?? "unknown"}`)
            .join("; ")}. Every keyword is in the table below.`}
          onMouseLeave={() => setHover(null)}
        >
          {scale.ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={scale.y(t)} y2={scale.y(t)} stroke="var(--line)" strokeWidth={1} />
              <text x={PAD.left - 6} y={scale.y(t) + 4} textAnchor="end" className="fill-ink3" style={{ fontSize: 11 }}>
                {compact(t)}
              </text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map((t) => (
            <text key={t} x={scale.x(t)} y={H - PAD.bottom + 16} textAnchor="middle" className="fill-ink3" style={{ fontSize: 11 }}>
              {t}
            </text>
          ))}
          <line x1={scale.x(50)} x2={scale.x(50)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--line2)" strokeDasharray="3 3" />
          <text x={W - PAD.right} y={H - 4} textAnchor="end" className="fill-ink3" style={{ fontSize: 11 }}>
            Difficulty →
          </text>
          <text x={PAD.left} y={H - 4} className="fill-ink3" style={{ fontSize: 11 }}>
            ← Easier
          </text>
          <text x={4} y={12} className="fill-ink3" style={{ fontSize: 11 }}>
            ↑ Searches a month
          </text>
          {closing.map((d) => (
            // A gap that closed: a dashed ring fading where it was.
            <circle
              key={`closed-${d.keyword}`}
              cx={scale.x(d.kd)}
              cy={scale.y(d.volume)}
              r={scale.r(d.score) * (1 + 0.4 * t)}
              fill="none"
              stroke="var(--ok)"
              strokeWidth={1.5}
              strokeDasharray="3 2"
              opacity={1 - t}
              className="pointer-events-none"
            />
          ))}
          {[...dots].reverse().map((d) => {
            const on = d.keyword === selected || d.keyword === hover?.keyword;
            const [cx, cy, r, o] = place(d);
            return (
              <circle
                key={d.keyword}
                cx={cx}
                cy={cy}
                r={Math.max(0, r) + (on ? 2 : 0)}
                fill={SERIES[d.kind].color}
                fillOpacity={(on ? 0.95 : 0.55) * o}
                strokeOpacity={o}
                stroke={on ? "var(--ink)" : SERIES[d.kind].color}
                strokeWidth={on ? 2 : 1}
                strokeDasharray={d.kd === null ? "2 2" : undefined}
                className="cursor-pointer"
                onMouseEnter={() => setHover(d)}
                onClick={() => onSelect(d.keyword)}
              />
            );
          })}
          {labels.map((l) => (
            <text key={`l-${l.item.keyword}`} x={l.x} y={l.y} textAnchor={l.anchor} opacity={moving ? t : 1} className="pointer-events-none fill-ink2" style={{ fontSize: 11 }}>
              {l.text}
            </text>
          ))}
        </svg>
        {shown && tip && (
          <div
            role="status"
            className="pointer-events-none absolute z-10 w-max max-w-[260px] -translate-x-1/2 -translate-y-[calc(100%+8px)] rounded-md border border-line2 bg-panel px-2.5 py-2 text-[11px] leading-4 text-ink shadow-lg"
            style={tip}
          >
            <p className="font-semibold">{shown.keyword}</p>
            <p className="text-ink2 tabular-nums">
              {shown.volume.toLocaleString("en-US")} searches a month · difficulty {shown.kd ?? "unknown"} · score {shown.score.toLocaleString("en-US")}
            </p>
            <p className="text-ink2">
              {shown.kind === "behind" ? `You're at #${shown.you}` : "You're not in the top 100"} · {shown.ranking} competitor{shown.ranking === 1 ? "" : "s"} ranking
            </p>
          </div>
        )}
      </div>
    </figure>
  );
}
