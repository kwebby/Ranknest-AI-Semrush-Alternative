"use client";

import { useMemo, useState } from "react";
import { Segmented } from "@/components/v2/Segmented";
import { formatNumber } from "@/lib/gsc/core";
import type { TrendRow } from "@/lib/gsc/types";
import { Key, MARK, Panel, signed, useTip } from "../kit";

/** Search Trends' two charts: a slope chart of both periods, and bars either side of no change. */

export type Way = "all" | "up" | "down";

const change = (row: TrendRow): number => row.currentClicks - row.prevClicks;
const isUp = (row: TrendRow): boolean => change(row) > 0;

/** The `n` biggest changes in clicks. With both ways on, half come from each when there are enough. */
function movers(rows: readonly TrendRow[], way: Way, n: number): TrendRow[] {
  const ups = rows.filter(isUp).sort((a, b) => change(b) - change(a));
  const downs = rows.filter((row) => change(row) < 0).sort((a, b) => change(a) - change(b));
  if (way === "up") return ups.slice(0, n);
  if (way === "down") return downs.slice(0, n);
  const up = Math.min(ups.length, Math.max(n / 2, n - downs.length));
  return [...ups.slice(0, up), ...downs.slice(0, n - up)];
}

const whose = (way: Way): string => (way === "up" ? "upward queries" : way === "down" ? "declining queries" : "movers");

const tipFor = (row: TrendRow) => ({
  title: row.query,
  about: { query: row.query, page: row.page },
  rows: [
    ["Previous 28 days", formatNumber(row.prevClicks)],
    ["Last 28 days", formatNumber(row.currentClicks)],
    ["Change", `${signed(change(row))} (${signed(row.deltaPct)}%)`],
  ] as [string, string][],
});

const H = 220;

export function TrendSlopes({
  rows,
  all,
  way,
  picked,
  onPick,
}: {
  /** The queries the table shows. */
  rows: TrendRow[];
  /** Both ways, for the totals. */
  all: TrendRow[];
  way: Way;
  picked: string | null;
  onPick: (query: string) => void;
}) {
  const tip = useTip();
  const top = useMemo(() => movers(rows, way, 10), [rows, way]);
  // A query picked in the table takes the last place, so both show the same one.
  const extra = rows.find((row) => row.query === picked && !top.includes(row));
  const shown = extra ? [...top.slice(0, 9), extra] : top;

  const lost = all.reduce((sum, row) => sum + Math.max(0, -change(row)), 0);
  const gained = all.reduce((sum, row) => sum + Math.max(0, change(row)), 0);

  // A log scale, so a steeper line is a bigger change in percent. A query with no clicks sits at 1.
  const values = shown.flatMap((row) => [Math.max(1, row.prevClicks), Math.max(1, row.currentClicks)]);
  const low = Math.log(Math.min(...values) * 0.92);
  const high = Math.log(Math.max(...values) * 1.06);
  const y = (v: number) => (1 - (Math.log(Math.max(1, v)) - low) / (high - low || 1)) * H;

  /** Where each label goes: level with its point, moved just enough that none overlap. */
  const spread = (read: (row: TrendRow) => number, gap: number): Map<string, number> => {
    const out = new Map<string, number>();
    const sorted = [...shown].sort((a, b) => y(read(a)) - y(read(b)));
    let last = -gap;
    for (const row of sorted) {
      last = Math.max(y(read(row)), last + gap);
      out.set(row.query, last);
    }
    let floor = H - gap / 2;
    for (const row of [...sorted].reverse()) {
      const at = Math.min(out.get(row.query) ?? 0, floor);
      out.set(row.query, at);
      floor = at - gap;
    }
    return out;
  };
  const left = spread((row) => row.prevClicks, 16);
  const right = spread((row) => row.currentClicks, 22);

  return (
    <Panel
      label="Clicks in both periods"
      title={`Net movement: ${signed(gained - lost)} clicks (${signed(-lost)} lost, ${signed(gained)} gained)`}
      subtitle={`The biggest ${whose(way)} by clicks${extra ? ", and your pick" : ""}. The scale is logarithmic, so steeper lines changed more in percent.`}
      actions={
        <span className="flex flex-wrap gap-x-4">
          <Key color="var(--s1)">{formatNumber(all.filter(isUp).length)} upward</Key>
          <Key color="var(--s2)">{formatNumber(all.filter((row) => change(row) < 0).length)} declining</Key>
        </span>
      }
    >
      {shown.length === 0 ? (
        <p className="px-5 py-8 text-center text-xs text-ink2">No rows match this report&apos;s criteria.</p>
      ) : (
        <div ref={tip.box} className="relative">
          <div className="overflow-x-auto px-4 pb-2 pt-1.5">
            <div
              role="group"
              aria-label="Clicks for each query in the previous 28 days and the last 28 days"
              className="grid min-w-[620px] grid-cols-[48px_22px_minmax(0,1fr)_34px_minmax(220px,320px)] text-xs text-ink"
            >
              <span className="col-span-3 pb-1 text-[11px] text-ink2">Previous 28 days, clicks</span>
              <span className="col-span-2 pb-1 text-[11px] text-ink2">Last 28 days, clicks</span>

              <div aria-hidden className="relative" style={{ height: H }}>
                {shown.map((row) => (
                  <span key={row.query} className="absolute right-1 -translate-y-1/2 text-ink2" style={{ top: left.get(row.query) }}>
                    {formatNumber(row.prevClicks)}
                  </span>
                ))}
              </div>
              <svg aria-hidden width={22} height={H} className="overflow-visible">
                {shown.map((row) => (
                  <path key={row.query} d={`M0 ${left.get(row.query)}L16 ${y(row.prevClicks)}`} fill="none" stroke="var(--line2)" strokeWidth={1} />
                ))}
              </svg>
              <div aria-hidden className="relative border-x border-line2" style={{ height: H }}>
                <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
                  {[...shown]
                    .sort((a, b) => Number(a.query === picked) - Number(b.query === picked))
                    .map((row) => (
                      <path
                        key={row.query}
                        d={`M0 ${y(row.prevClicks)}L100 ${y(row.currentClicks)}`}
                        fill="none"
                        stroke={isUp(row) ? "var(--s1)" : "var(--s2)"}
                        strokeWidth={row.query === picked ? 4 : 2}
                        opacity={row.query === picked ? 1 : 0.75}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                </svg>
                {shown.flatMap((row) =>
                  [
                    ["0%", row.prevClicks],
                    ["100%", row.currentClicks],
                  ].map(([x, v]) => (
                    <span
                      key={`${row.query} ${x}`}
                      className="absolute size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{ left: x, top: y(Number(v)), backgroundColor: isUp(row) ? "var(--s1)" : "var(--s2)" }}
                    />
                  )),
                )}
              </div>
              <svg aria-hidden width={34} height={H} className="overflow-visible">
                {shown.map((row) => (
                  <path key={row.query} d={`M7 ${y(row.currentClicks)}L32 ${right.get(row.query)}`} fill="none" stroke="var(--line2)" strokeWidth={1} />
                ))}
              </svg>
              <div className="relative" style={{ height: H }}>
                {shown.map((row) => {
                  const on = row.query === picked;
                  return (
                    <button
                      key={row.query}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${row.query}, from ${formatNumber(row.prevClicks)} to ${formatNumber(row.currentClicks)} clicks, ${signed(change(row))}`}
                      onClick={() => onPick(row.query)}
                      {...tip.on(tipFor(row))}
                      className={`${MARK} absolute inset-x-0 flex h-5 -translate-y-1/2 items-center gap-2 rounded-[5px] px-1.5 text-left ${on ? "bg-tint" : "hover:bg-raise"}`}
                      style={{ top: right.get(row.query) }}
                    >
                      <span className="w-10 shrink-0 text-right font-medium">{formatNumber(row.currentClicks)}</span>
                      <span className="min-w-0 flex-1 truncate">{row.query}</span>
                      <span className="shrink-0 text-ink2">{signed(change(row))}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {tip.card}
        </div>
      )}
    </Panel>
  );
}

/** The biggest changes as bars: declining to the left of no change, upward to the right. */
export function RiseAndFall({ rows, way, picked, onPick }: { rows: TrendRow[]; way: Way; picked: string | null; onPick: (query: string) => void }) {
  const [mode, setMode] = useState<"clicks" | "percent">("clicks");
  const tip = useTip();
  const isPercent = mode === "percent";
  const value = (row: TrendRow) => (isPercent ? row.deltaPct : change(row));

  const top = useMemo(() => movers(rows, way, 16), [rows, way]);
  const extra = rows.find((row) => row.query === picked && !top.includes(row));
  const shown = [...top, ...(extra ? [extra] : [])].sort((a, b) => value(b) - value(a));
  const most = Math.max(1, ...shown.map((row) => Math.abs(value(row))));

  return (
    <Panel
      label="Rise and fall"
      title={isPercent ? "Change in percent, either side of no change" : "Change in clicks, either side of no change"}
      subtitle={`The ${top.length} biggest ${whose(way)} by clicks${extra ? ", and your pick" : ""}.`}
      actions={
        <Segmented
          label="Measure"
          size="sm"
          options={[
            { value: "clicks", label: "Clicks" },
            { value: "percent", label: "Percent" },
          ]}
          value={mode}
          onChange={setMode}
        />
      }
    >
      {shown.length === 0 ? (
        <p className="px-5 py-8 text-center text-xs text-ink2">No rows match this report&apos;s criteria.</p>
      ) : (
        <div ref={tip.box} className="relative">
          <div className="overflow-x-auto">
            <div role="group" aria-label={isPercent ? "Change in percent for each query" : "Change in clicks for each query"} className="min-w-[600px] px-2 pb-3 pt-2">
              <div aria-hidden className="grid grid-cols-2 px-2 pb-1.5 text-[11px] text-ink2">
                <span className="pr-2.5 text-right">← Declining</span>
                <span className="pl-2.5">Upward →</span>
              </div>
              {shown.map((row) => {
                const up = value(row) > 0;
                const on = row.query === picked;
                const label = <span className="truncate">{row.query}</span>;
                const amount = (
                  <span className="shrink-0 font-medium">
                    {signed(value(row))}
                    {isPercent ? "%" : ""}
                  </span>
                );
                const width = `${(Math.abs(value(row)) / most) * 78}%`;
                return (
                  <button
                    key={row.query}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${row.query}, ${up ? "up" : "down"} ${signed(value(row))} ${isPercent ? "percent" : "clicks"}`}
                    onClick={() => onPick(row.query)}
                    {...tip.on(tipFor(row))}
                    className={`${MARK} grid w-full grid-cols-2 rounded-md px-2 text-left text-xs text-ink ${on ? "bg-tint" : "hover:bg-raise"}`}
                  >
                    <span className="flex h-7 min-w-0 items-center justify-end gap-2 border-r border-ink3 pl-2">
                      {up ? (
                        <span className="min-w-0 truncate pr-2.5">{row.query}</span>
                      ) : (
                        <>
                          {amount}
                          <span className="h-[18px] shrink-0 rounded-l bg-s2" style={{ width }} />
                        </>
                      )}
                    </span>
                    <span className="flex h-7 min-w-0 items-center gap-2 pr-2">
                      {up ? (
                        <>
                          <span className="h-[18px] shrink-0 rounded-r bg-s1" style={{ width }} />
                          {amount}
                        </>
                      ) : (
                        <span className="flex min-w-0 pl-2.5">{label}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {tip.card}
        </div>
      )}
    </Panel>
  );
}
