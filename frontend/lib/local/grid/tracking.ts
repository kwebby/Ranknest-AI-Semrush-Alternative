/**
 * Tracking: every tracked keyword's scans over time, the competitors seen in them, and the plan for
 * "Update all" (re-scan each tracked keyword at its last settings, as one paid order). Pure functions,
 * client-safe; the route reads the runs and calls these.
 */

import { GOOGLE_MAPS_PRICE, roundUsd } from "@/lib/dataforseo/prices";
import type { LocalRun, LocalRunSummary, Place } from "../types";
import { competitorStats, metricsFor } from "./metrics";
import type { GridQueue, GridRunData, GridShape, RankMetrics } from "./types";

/** A keyword's scan settings when it has never been scanned. */
export const DEFAULT_SETTINGS = { size: 7, radiusKm: 3, shape: "square" as GridShape };
/** Scans kept per keyword for the history lines. */
export const HISTORY = 12;
/** Competitors shown: the best this many of each keyword's latest scan, plus every followed one. */
export const TOP_PER_KEYWORD = 15;

export interface ScanPoint {
  runId: string;
  at: string;
  size: number;
  radiusKm: number;
  shape: GridShape;
  queue: GridQueue;
  m: RankMetrics;
}

export interface TrackedKeyword {
  keyword: string;
  /** In the business's tracked list (a scan of a keyword since removed from it is still shown). */
  tracked: boolean;
  running: boolean;
  /** Finished scans, newest first (at most HISTORY). */
  scans: ScanPoint[];
}

export interface TrackedCompetitor {
  cid: string;
  place: Place | null;
  followed: boolean;
  /** Per keyword, its metrics on that keyword's scans, newest first. */
  byKeyword: Record<string, { at: string; m: RankMetrics }[]>;
}

export interface Tracking {
  keywords: TrackedKeyword[];
  competitors: TrackedCompetitor[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Builds the tracking view from the business's grid runs (finished ones with their data). */
export function trackingOf(input: {
  cid: string;
  tracked: readonly string[];
  watched: readonly string[];
  runs: readonly LocalRunSummary[];
  data: Record<string, LocalRun<GridRunData>>;
  places?: Record<string, Place>;
}): Tracking {
  const { cid, tracked, watched, runs, data } = input;
  const labels: string[] = [...tracked];
  for (const r of runs) if (!labels.some((l) => same(l, r.label))) labels.push(r.label);

  const keywords: TrackedKeyword[] = labels.map((keyword) => {
    const mine = runs.filter((r) => same(r.label, keyword));
    const scans = mine
      .filter((r) => r.status === "done" && data[r.id])
      .slice(0, HISTORY)
      .map((r) => {
        const d = data[r.id].data;
        return { runId: r.id, at: r.finishedAt ?? r.createdAt, size: d.size, radiusKm: d.radiusKm, shape: d.shape, queue: d.queue, m: metricsFor(d.points, cid) };
      });
    return { keyword, tracked: tracked.some((t) => same(t, keyword)), running: mine.some((r) => r.status === "running"), scans };
  });

  // Who to follow over time: the best of each keyword's latest scan, and every followed business.
  const places: Record<string, Place> = { ...(input.places ?? {}) };
  const chosen = new Set<string>(watched);
  for (const k of keywords) {
    const latest = k.scans[0] ? data[k.scans[0].runId].data : null;
    if (!latest) continue;
    Object.assign(places, latest.places);
    for (const s of competitorStats(latest).filter((s) => s.cid !== cid).slice(0, TOP_PER_KEYWORD)) chosen.add(s.cid);
  }
  for (const k of keywords) for (const s of k.scans) for (const [c, p] of Object.entries(data[s.runId].data.places)) places[c] ??= p;
  chosen.delete(cid);

  const competitors: TrackedCompetitor[] = [...chosen].map((c) => {
    const byKeyword: TrackedCompetitor["byKeyword"] = {};
    for (const k of keywords) if (k.scans.length) byKeyword[k.keyword] = k.scans.map((s) => ({ at: s.at, m: metricsFor(data[s.runId].data.points, c) }));
    return { cid: c, place: places[c] ?? null, followed: watched.includes(c), byKeyword };
  });
  return { keywords, competitors };
}

export interface UpdatePlan {
  items: { keyword: string; size: number; radiusKm: number; shape: GridShape; points: number; price: number }[];
  skipped: { keyword: string; why: string }[];
  total: number;
}

/**
 * "Update all": each tracked keyword again at its last scan's settings (a never-scanned one at the
 * latest settings used, or DEFAULT_SETTINGS), at one speed. A keyword with a scan still running is
 * left out (it isn't bought twice).
 */
export function planUpdate(tracked: readonly string[], runs: readonly LocalRunSummary[], queue: GridQueue): UpdatePlan {
  const settingsOf = (r: LocalRunSummary | undefined) => {
    const s = (r?.summary ?? {}) as Record<string, unknown>;
    const size = Number(s.size), radiusKm = Number(s.radiusKm);
    return r && Number.isFinite(size) && size > 0 && Number.isFinite(radiusKm) && radiusKm > 0 ? { size, radiusKm, shape: (s.shape === "circle" ? "circle" : "square") as GridShape } : null;
  };
  const fallback = settingsOf(runs.find((r) => settingsOf(r))) ?? DEFAULT_SETTINGS;
  const items: UpdatePlan["items"] = [];
  const skipped: UpdatePlan["skipped"] = [];
  for (const keyword of tracked) {
    const mine = runs.filter((r) => same(r.label, keyword));
    if (mine.some((r) => r.status === "running")) {
      skipped.push({ keyword, why: "a scan of it is still running" });
      continue;
    }
    const set = settingsOf(mine.find((r) => settingsOf(r))) ?? fallback;
    const points = set.size * set.size;
    items.push({ keyword, ...set, points, price: roundUsd(points * GOOGLE_MAPS_PRICE[queue]) });
  }
  return { items, skipped, total: roundUsd(items.reduce((t, i) => t + i.price, 0)) };
}
