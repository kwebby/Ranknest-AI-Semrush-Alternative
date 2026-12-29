/**
 * Every pull of a business, merged into what the wall shows. Client-safe, pure.
 *
 * Reviews are merged by review id; a later pull replaces an earlier copy, because a reply (or an edit) can come
 * after the first pull. Coverage says how much of history the pulls hold without holes: a pull that got fewer
 * reviews than it asked for got all of them; a small "only new ones" pull that doesn't reach back to the reviews
 * already held leaves a gap, and counts over time start after it.
 */

import type { Coverage, PullData, PullTarget, Review, ReviewSet } from "./types";

export interface PullRun {
  createdAt: string;
  data: PullData;
}

const timeOf = (r: Review): number => {
  const t = r.at ? Date.parse(r.at) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

const newestFirst = (a: Review, b: Review): number => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id);

/**
 * Whether a pull got every review the business had: as many as Google counts, or fewer than were asked for when
 * that's about all Google counts (removed reviews can leave Google's count a little high). Fewer than asked but far
 * fewer than Google counts means DataForSEO stopped short: the newest are there without gaps, the rest aren't.
 * With no count from Google, fewer than asked is taken as all.
 */
export function gotAll(t: Pick<PullTarget, "depth" | "reviews" | "info">): boolean {
  const got = t.reviews.length;
  const total = t.info?.reviewsCount;
  if (typeof total === "number" && total > 0) return got >= total || (got < t.depth && got >= 0.9 * total);
  return got < t.depth;
}

/** The targets a pull collected, oldest pull first. */
export function collected(runs: readonly PullRun[]): PullTarget[] {
  return [...runs]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .flatMap((r) => (Array.isArray(r.data?.targets) ? r.data.targets : []))
    .filter((t) => t.status === "done");
}

/** Merge one business's collected targets (oldest first). */
export function mergeTargets(cid: string, targets: readonly PullTarget[], own: boolean, fallbackName = "Competitor"): ReviewSet {
  const byId = new Map<string, Review>();
  let complete = false;
  let since: number | null = null;
  let gap = false;
  let newest = -Infinity;
  let name: string | null = null;
  let rating: number | null = null;
  let reviewsCount: number | null = null;
  let placeId: string | null = null;
  let pulledAt: string | null = null;
  for (const t of targets) {
    const all = gotAll(t);
    const times = t.reviews.map(timeOf).filter((v) => Number.isFinite(v));
    const oldest = times.length ? Math.min(...times) : null;
    const overlaps = byId.size > 0 && (t.reviews.some((r) => byId.has(r.id)) || (oldest !== null && oldest <= newest));
    if (all) {
      complete = true;
      since = null;
      gap = false;
    } else if (byId.size === 0) {
      since = oldest;
    } else if (overlaps) {
      // It joins what's held: coverage stays as it was (complete stays complete).
      if (!complete && oldest !== null && (since === null || oldest < since)) since = oldest;
    } else {
      // Newer reviews than it could reach were missed in between.
      complete = false;
      since = oldest;
      gap = true;
    }
    for (const r of t.reviews) {
      byId.set(r.id, r);
      newest = Math.max(newest, timeOf(r));
    }
    name = t.info?.name ?? name ?? t.name;
    if (t.info?.rating != null) rating = t.info.rating;
    if (t.info?.reviewsCount != null) reviewsCount = t.info.reviewsCount;
    if (t.info?.placeId) placeId = t.info.placeId;
    pulledAt = t.collectedAt ?? pulledAt;
  }
  const coverage: Coverage = { complete, since: complete || since === null ? null : new Date(since).toISOString(), gap };
  return {
    cid,
    placeId,
    name: name ?? fallbackName,
    own,
    rating,
    reviewsCount,
    reviews: [...byId.values()].sort(newestFirst),
    coverage,
    pulledAt,
    pulls: targets.length,
  };
}

/** Every business pulled across these runs: the user's own first, then competitors by name. */
export function mergeRuns(runs: readonly PullRun[], ownCid: string): ReviewSet[] {
  const groups = new Map<string, PullTarget[]>();
  for (const t of collected(runs)) {
    const list = groups.get(t.cid) ?? [];
    list.push(t);
    groups.set(t.cid, list);
  }
  return [...groups.entries()]
    .map(([cid, targets]) => mergeTargets(cid, targets, cid === ownCid, targets[0]?.name))
    .sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
}
