/**
 * The map grid's shapes. Client-safe: the page and the runner share them.
 *
 * A grid scan asks Google Maps the same keyword from many points around the business (one DataForSEO
 * Maps search per point) and keeps, per point, the order of the places Google showed there. Every
 * rank, for the business and for every competitor seen, is worked out from that order (./metrics.ts).
 */

import type { Place } from "../types";

export type GridShape = "square" | "circle";
/** Standard is queued (task_post → tasks_ready → task_get, within 45 minutes); Live answers in seconds and costs more. */
export type GridQueue = "standard" | "live";

export const GRID_SIZES = [3, 5, 7, 9, 11, 13] as const;
export const GRID_RADII_KM = [0.5, 1, 2, 3, 5, 8, 10, 15, 20, 30] as const;
/** One zoom for every point of every run, so scans compare (DataForSEO's grid recipe: fix one between 13z and 15z). */
export const GRID_ZOOM = 14;
/** Results read per point. Depth 20 costs the same as 100. */
export const GRID_DEPTH = 20;
/** In `cids`, a rank Google filled with a place that can't be matched. */
export const NO_CID = "";
/** What "not found in the top 20" counts as in ATRP. */
export const NOT_FOUND_RANK = 21;
export const MAX_RADIUS_KM = 30;

/**
 * pending      not sent yet
 * posting      being sent (Live: in flight; Standard: in a task_post whose answer hasn't been read)
 * posted       queued at DataForSEO with a task id; collecting it is free
 * done         collected: `cids` holds the order Google showed there
 * failed       DataForSEO answered with an error, or it couldn't be read; `note` says why
 * unconfirmed  sent, but the answer was lost and it wasn't found among the finished tasks: it may have been charged
 * skipped      never sent (nothing was charged for it); `note` says why
 */
export type PointStatus = "pending" | "posting" | "posted" | "done" | "failed" | "unconfirmed" | "skipped";

export interface GridPoint {
  /** "r2c4" (square) or "g2p5" (circle: ring 2, point 5); "c" is the centre of a circle. */
  key: string;
  /** Square: row from the north and column from the west, 1-based. Circle: row is the ring, col the point on it (from north, clockwise). */
  row: number;
  col: number;
  /** Steps out from the centre: 0 at the business. Animations go ring by ring. */
  ring: number;
  lat: number;
  lng: number;
}

export interface GridPointData extends GridPoint {
  /** A spot check asks several keywords at one place: each point carries its own. A grid's points use the run's. */
  keyword?: string;
  /** The tag the task was sent with, so a lost task_post answer can still be found in tasks_ready. */
  tag: string | null;
  taskId: string | null;
  status: PointStatus;
  /**
   * The places' cids by rank at this point: `cids[r - 1]` is the place at rank r (at most GRID_DEPTH).
   * A rank whose place can't be matched (no cid, or a place already listed higher) holds NO_CID, so no
   * later rank moves up.
   */
  cids: string[] | null;
  /** USD DataForSEO reported for this point. */
  cost: number;
  note: string | null;
  postedAt: string | null;
}

export interface GridRunData {
  v: 1;
  keyword: string;
  size: number;
  radiusKm: number;
  shape: GridShape;
  queue: GridQueue;
  zoom: number;
  languageCode: string;
  center: { lat: number; lng: number };
  /** The business's own cid: its rank at a point is where this shows in that point's order. */
  cid: string;
  points: GridPointData[];
  /** Every place seen at any point, by cid. */
  places: Record<string, Place>;
  /** The price the user approved, in USD. */
  approved: number;
  /** A spot check: one place, one point per keyword (run kind "spot"). */
  spot?: boolean;
}

/** A spot check's summary. */
export interface SpotSummary {
  lat: number;
  lng: number;
  keywords: number;
  /** Keywords where the business is in the top 20 / top 3 / #1 there. */
  found: number;
  top3: number;
  top1: number;
}

/** A grid run's summary (the Overview and lists read it). */
export interface GridSummary {
  keyword: string;
  size: number;
  radiusKm: number;
  shape: GridShape;
  queue: GridQueue;
  points: number;
  found: number;
  arp: number | null;
  atrp: number | null;
  /** 0–1 */
  solv: number | null;
}

/** How one business ranks across a scan. */
export interface RankMetrics {
  /** Points with a result. */
  points: number;
  /** Points where it shows in the top 20. */
  found: number;
  /** Average rank where found. */
  arp: number | null;
  /** Average rank over all points, not found counted as NOT_FOUND_RANK. */
  atrp: number | null;
  /** Share of points where it's in the top 3, 0–1. */
  solv: number | null;
  /** Points where it's in the top 3. */
  top3: number;
  /** Points where it's #1. */
  top1: number;
}

export interface CompetitorStat extends RankMetrics {
  cid: string;
}

/** GET /api/local/grid/competitors: how every place ranks in the latest finished scan of one keyword. */
export interface CompetitorScan {
  runId: string;
  keyword: string;
  at: string;
  size: number;
  radiusKm: number;
  shape: GridShape;
  stats: CompetitorStat[];
}

/** A neighbours search's data (run kind "neighbours"). */
export interface NeighboursData {
  radiusKm: number;
  category: string;
  total: number | null;
  places: Place[];
}
