/**
 * Ranks and scores from a grid scan, one definition everywhere. Client-safe.
 *
 *  - Rank at a point: 1-based position of the cid in that point's Maps results (depth 20); not found = null.
 *  - ARP: mean rank over the points where it's found.
 *  - ATRP: mean over all points, not found counted as 21.
 *  - SoLV: share of points with rank ≤ 3.
 *
 * Points without a result (failed, not sent, still waiting) count for nobody.
 */

import { GRID_DEPTH, NO_CID, NOT_FOUND_RANK, type CompetitorStat, type GridPointData, type GridRunData, type GridSummary, type RankMetrics } from "./types";

type Ranked = Pick<GridPointData, "cids">;

/** The cid's rank at a point: a number, null when not in the top 20, undefined when the point has no result. */
export function rankAt(point: Ranked, cid: string): number | null | undefined {
  if (!point.cids) return undefined;
  const i = cid === NO_CID ? -1 : point.cids.indexOf(cid);
  return i >= 0 && i < GRID_DEPTH ? i + 1 : null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function metricsFor(points: readonly Ranked[], cid: string): RankMetrics {
  let counted = 0, found = 0, sumFound = 0, sumAll = 0, top3 = 0, top1 = 0;
  for (const p of points) {
    const rank = rankAt(p, cid);
    if (rank === undefined) continue;
    counted++;
    if (rank === null) {
      sumAll += NOT_FOUND_RANK;
      continue;
    }
    found++;
    sumFound += rank;
    sumAll += rank;
    if (rank <= 3) top3++;
    if (rank === 1) top1++;
  }
  return {
    points: counted,
    found,
    arp: found ? round2(sumFound / found) : null,
    atrp: counted ? round2(sumAll / counted) : null,
    solv: counted ? top3 / counted : null,
    top3,
    top1,
  };
}

/** Every place seen in the scan, with its metrics, best ATRP first (then most points in the top 3, then name). */
export function competitorStats(data: Pick<GridRunData, "points" | "places">): CompetitorStat[] {
  const seen = new Set<string>();
  for (const p of data.points) for (const cid of p.cids ?? []) if (cid !== NO_CID) seen.add(cid);
  return [...seen]
    .map((cid) => ({ cid, ...metricsFor(data.points, cid) }))
    .sort((a, b) => (a.atrp ?? 99) - (b.atrp ?? 99) || b.top3 - a.top3 || b.top1 - a.top1 || (data.places[a.cid]?.name ?? "").localeCompare(data.places[b.cid]?.name ?? ""));
}

export function summaryOf(data: GridRunData): GridSummary {
  const m = metricsFor(data.points, data.cid);
  return { keyword: data.keyword, size: data.size, radiusKm: data.radiusKm, shape: data.shape, queue: data.queue, points: m.points, found: m.found, arp: m.arp, atrp: m.atrp, solv: m.solv };
}

/** Whether two scans used the same points, so a point in one is the same place in the other. */
export const sameGrid = (a: Pick<GridRunData, "size" | "radiusKm" | "shape" | "center">, b: Pick<GridRunData, "size" | "radiusKm" | "shape" | "center">): boolean =>
  a.size === b.size && a.shape === b.shape && Math.abs(a.radiusKm - b.radiusKm) < 1e-6 && Math.abs(a.center.lat - b.center.lat) < 1e-5 && Math.abs(a.center.lng - b.center.lng) < 1e-5;
