import type { DomainShare, GapRow, VisPlatform } from "@/lib/geo/visibility/types";

/**
 * The sums behind the Competitors page's extra views, from the same rows its tables show. Pure, so
 * they're tested (__tests__/competitors.test.ts).
 */

/** A gap's id: one keyword on one platform. */
export const gapId = (g: Pick<GapRow, "platform" | "key">): string => `${g.platform}:${g.key}`;

/** The server's own rule for the gap list (lib/geo/visibility/views queryGaps), so the board and the table agree. */
export function filterGaps(gaps: readonly GapRow[], platform: string, search: string): GapRow[] {
  const want = search.trim().toLowerCase();
  return gaps.filter((g) => (!platform || g.platform === platform) && (!want || g.key.includes(want) || g.competitors.some((c) => c.d.includes(want))));
}

export interface GapLane {
  /** The site cited first instead of you. Null for the last lane, which has every other site's gaps. */
  domain: string | null;
  /** How many sites the lane covers. */
  sites: number;
  gaps: GapRow[];
}

/** The gaps by the site cited first, most gaps first. Past `most` sites, the rest share one lane, so every gap is on the board once. */
export function gapLanes(gaps: readonly GapRow[], most = 8): GapLane[] {
  const bySite = new Map<string, GapRow[]>();
  for (const g of gaps) {
    const first = g.competitors[0]?.d;
    if (!first) continue;
    const list = bySite.get(first);
    if (list) list.push(g);
    else bySite.set(first, [g]);
  }
  const lanes = [...bySite].map(([domain, list]): GapLane => ({ domain, sites: 1, gaps: list })).sort((a, b) => b.gaps.length - a.gaps.length || (a.domain ?? "").localeCompare(b.domain ?? ""));
  if (lanes.length <= most + 1) return lanes;
  const rest = lanes.slice(most);
  const keep = new Set(rest.flatMap((l) => l.gaps));
  // The shared lane keeps the gap list's own order.
  return [...lanes.slice(0, most), { domain: null, sites: rest.length, gaps: gaps.filter((g) => keep.has(g)) }];
}

export function gapsByPlatform(gaps: readonly GapRow[], platforms: readonly VisPlatform[]): { platform: VisPlatform; count: number }[] {
  return platforms.map((platform) => ({ platform, count: gaps.filter((g) => g.platform === platform).length }));
}

export interface Place {
  platform: VisPlatform;
  /** Your citations there. */
  you: number;
  /** How many listed sites have more. */
  ahead: number;
  /** The most-cited site that isn't you. Null when nobody else is cited there. */
  rival: { domain: string; citations: number } | null;
}

/** Where you stand on a platform among the sites listed. */
export function placeOn(domains: readonly DomainShare[], platform: VisPlatform): Place {
  const count = (d: DomainShare) => d.byPlatform[platform] ?? 0;
  const mine = domains.find((d) => d.isYou);
  const you = mine ? count(mine) : 0;
  const others = domains.filter((d) => !d.isYou && count(d) > 0);
  const rival = others.reduce<DomainShare | null>((best, d) => (!best || count(d) > count(best) ? d : best), null);
  return { platform, you, ahead: others.filter((d) => count(d) > you).length, rival: rival ? { domain: rival.domain, citations: count(rival) } : null };
}

/** The most-cited sites, with yours added when it isn't one of them. */
export function leaders(domains: readonly DomainShare[], most: number): DomainShare[] {
  const top = domains.slice(0, most);
  const you = domains.find((d) => d.isYou);
  return you && !top.includes(you) ? [...top, you] : top;
}

/** A round top for a scale of whole numbers: 1, 2 or 5 times a power of ten. */
export function roundTop(highest: number): number {
  if (highest <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(highest));
  return ([1, 2, 5, 10].find((m) => m * power >= highest) ?? 10) * power;
}
