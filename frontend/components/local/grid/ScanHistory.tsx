"use client";

/**
 * Earlier scans of the keyword as a table with small maps (your rank at each point, in the rank
 * colours). Choosing one moves the page's timeline to it.
 */

import { metricsFor, sameGrid } from "@/lib/local/grid/metrics";
import type { GridRunData } from "@/lib/local/grid/types";
import type { LocalRun, LocalRunSummary } from "@/lib/local/types";
import { StatusMark } from "@/components/v2/StatusMark";
import { RANK_FILL, levelOf } from "./rankScale";
import { valueAt } from "./GridLayer";
import { fmtPct, fmtRank } from "./GridMetrics";

type GridRun = LocalRun<GridRunData>;

function MiniMap({ data, cid, size = 72 }: { data: GridRunData; cid: string; size?: number }) {
  const cos = Math.cos((data.center.lat * Math.PI) / 180);
  const span = data.radiusKm / 111.32;
  const pad = 7;
  const dot = Math.max(1.6, Math.min(4.5, (size - pad * 2) / data.size / 2.6));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="block shrink-0 rounded-md border border-line bg-sunk">
      {data.points.map((p) => {
        const x = size / 2 + (((p.lng - data.center.lng) * cos) / span) * (size / 2 - pad);
        const y = size / 2 - ((p.lat - data.center.lat) / span) * (size / 2 - pad);
        const v = valueAt(p, cid);
        if (v === "waiting" || v === "failed") return <circle key={p.key} cx={x} cy={y} r={dot * 0.6} fill="var(--line2)" />;
        return <circle key={p.key} cx={x} cy={y} r={dot} fill={RANK_FILL[levelOf(v)]} />;
      })}
    </svg>
  );
}

const when = (iso: string): string => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const money = (n: number): string => `$${n < 0.01 ? n.toFixed(4) : n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/**
 * Every scan of the keyword as a row: a small map of your ranks, the grid, the scores and the cost.
 * Choosing a row shows that scan (the page moves its timeline to it).
 */
export function ScanTable({
  runs,
  data,
  selectedId,
  cid,
  onSelect,
  scrollClass = "",
}: {
  runs: LocalRunSummary[];
  data: Record<string, GridRun>;
  selectedId: string | null;
  cid: string;
  onSelect: (id: string) => void;
  /** A height limit: the table scrolls in its own box with the header kept in view. */
  scrollClass?: string;
}) {
  return (
    <div className={`${scrollClass} overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel`}>
      <table className="rn-tbl w-full">
        <caption className="sr-only">Scans of this keyword, newest first. Choose one to show it on the map.</caption>
        <thead>
          <tr>
            <th scope="col">Scan</th>
            <th scope="col">Grid</th>
            <th scope="col" className="text-right">Top 3 share</th>
            <th scope="col" className="text-right" title="Average rank over the points where you're in the top 20">Average rank</th>
            <th scope="col" className="text-right" title="Average over every point, with 'not in the top 20' counted as 21">Average total rank</th>
            <th scope="col" className="text-right">Found at</th>
            <th scope="col">Status</th>
            <th scope="col" className="text-right">Cost</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const run = data[r.id];
            const m = run ? metricsFor(run.data.points, cid) : null;
            const sum = (r.summary ?? {}) as Record<string, unknown>;
            const on = r.id === selectedId;
            return (
              <tr key={r.id} className={on ? "bg-raise" : undefined} aria-current={on ? "true" : undefined}>
                <td>
                  <button
                    type="button"
                    onClick={() => onSelect(r.id)}
                    aria-label={`Show the scan of ${when(r.createdAt)} on the map`}
                    className="flex items-center gap-2.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
                  >
                    {run ? <MiniMap data={run.data} cid={cid} size={44} /> : <span className="block size-[44px] rounded-md border border-line bg-sunk" />}
                    <span className="flex flex-col whitespace-nowrap">
                      <span className={`tabular-nums text-acc ${on ? "font-semibold" : ""}`}>{when(r.createdAt)}</span>
                      <span className="text-[11px] text-ink2">{on ? "Shown on the map" : "Show on the map"}</span>
                    </span>
                  </button>
                </td>
                <td className="tabular-nums whitespace-nowrap">
                  {String(sum.size ?? "?")} × {String(sum.size ?? "?")} · {String(sum.radiusKm ?? "?")} km
                  <span className="block text-[11px] text-ink2">
                    {sum.shape === "circle" ? "Circle" : "Square"} · {sum.queue === "live" ? "Live" : "Standard"}
                  </span>
                </td>
                <td className="text-right tabular-nums">{m ? fmtPct(m.solv) : "…"}</td>
                <td className="text-right tabular-nums">{m ? fmtRank(m.arp) : "…"}</td>
                <td className="text-right tabular-nums">{m ? fmtRank(m.atrp) : "…"}</td>
                <td className="text-right tabular-nums whitespace-nowrap">{m ? `${m.found} of ${m.points}` : "…"}</td>
                <td>
                  {r.status === "running" ? (
                    <StatusMark tone="mid">Running</StatusMark>
                  ) : r.status !== "done" ? (
                    <StatusMark tone="bad">{r.status === "failed" ? "Failed" : "Stopped"}</StatusMark>
                  ) : (
                    <span className="text-ink2">Done</span>
                  )}
                </td>
                <td className="text-right tabular-nums text-ink2">{r.cost === null ? "—" : money(r.cost)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The older scans the shown one can be compared with: same keyword and the same points. */
export const comparableWith = (shown: GridRun, runs: LocalRunSummary[], data: Record<string, GridRun>): GridRun[] =>
  runs
    .filter((r) => r.id !== shown.id && r.status === "done" && Date.parse(r.createdAt) < Date.parse(shown.createdAt))
    .map((r) => data[r.id])
    .filter((r): r is GridRun => !!r && sameGrid(r.data, shown.data));
