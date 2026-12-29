/**
 * What earlier runs already know about the places around a business, read from their saved data.
 * Client-safe and pure: the routes load the runs, these read them.
 *
 * The map grid (lib/local/grid) saves per point the cids Google Maps listed there, in order, and a
 * `places` map cid → Place. The readers here accept every shape a saved run may have and skip
 * anything they can't read: a run that doesn't parse
 * gives nothing, never an error. The same goes for the nearby-businesses and profile runs.
 */

import { hostOf } from "../place";
import type { Place } from "../types";

type Obj = Record<string, unknown>;

const record = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Grid points are read 20 deep, as they're scanned. */
export const GRID_DEPTH = 20;
export const NOT_FOUND_RANK = 21;

/** A Place from saved data, or null when it isn't one (no cid or no name). Missing fields are null. */
export function asPlace(v: unknown): Place | null {
  const p = record(v);
  const cid = text(p.cid) ?? (typeof p.cid === "number" ? String(p.cid) : null);
  const name = text(p.name) ?? text(p.title);
  if (!cid || !name) return null;
  const url = text(p.url);
  return {
    cid,
    placeId: text(p.placeId) ?? text(p.place_id),
    name,
    category: text(p.category),
    categories: Array.isArray(p.categories) ? p.categories.filter((c): c is string => typeof c === "string") : [],
    address: text(p.address),
    city: text(p.city),
    region: text(p.region),
    countryCode: text(p.countryCode),
    lat: num(p.lat),
    lng: num(p.lng),
    rating: num(p.rating),
    reviews: num(p.reviews),
    phone: text(p.phone),
    url,
    domain: text(p.domain)?.replace(/^www\./, "").toLowerCase() ?? hostOf(url),
    claimed: typeof p.claimed === "boolean" ? p.claimed : null,
    photos: num(p.photos),
    priceLevel: text(p.priceLevel),
    openNow: text(p.openNow),
  };
}

/** Every place a run's data carries: a `places` map or list, `items`, `neighbours`, or one `place`. */
export function placesIn(data: unknown): Place[] {
  const d = record(data);
  const out: Place[] = [];
  const take = (v: unknown) => {
    if (Array.isArray(v)) for (const x of v) {
      const p = asPlace(x);
      if (p) out.push(p);
    } else if (v && typeof v === "object") {
      const one = asPlace(v);
      if (one) out.push(one);
      else for (const x of Object.values(v as Obj)) {
        const p = asPlace(x);
        if (p) out.push(p);
      }
    }
  };
  for (const key of ["places", "items", "neighbours", "businesses", "competitors"]) take(d[key]);
  take(d.place);
  return out;
}

const cidOf = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : text(record(v).cid) ?? (typeof record(v).cid === "number" ? String(record(v).cid) : null));

/** One point's ordered cids, or null when the point holds no list (not scanned, failed). */
function cidsOfPoint(p: unknown): string[] | null {
  if (Array.isArray(p)) return p.map(cidOf).filter((c): c is string => !!c);
  const o = record(p);
  for (const key of ["cids", "ranking", "results", "order", "items", "top", "places"]) {
    if (Array.isArray(o[key])) return (o[key] as unknown[]).map(cidOf).filter((c): c is string => !!c);
  }
  return null;
}

/** A grid scan as the gap and AI pages use it: the keyword, each scanned point's cids in order, its places. */
export interface GridView {
  runId: string;
  keyword: string;
  at: string;
  points: string[][];
  places: Map<string, Place>;
}

/** Reads one grid run, or null when it holds no scanned point. */
export function gridOf(run: { id: string; label: string; createdAt: string; data: unknown }): GridView | null {
  const d = record(run.data);
  const raw = Array.isArray(d.points) ? d.points : Array.isArray(d.grid) ? d.grid : Array.isArray(d.cells) ? d.cells : [];
  const points = raw.map(cidsOfPoint).filter((p): p is string[] => p !== null).map((p) => p.slice(0, GRID_DEPTH));
  if (!points.length) return null;
  const places = new Map(placesIn(d).map((p) => [p.cid, p]));
  return { runId: run.id, keyword: text(d.keyword) ?? run.label, at: run.createdAt, points, places };
}

/** A competitor worth comparing, with where it came from and how it does on this business's map scans. */
export interface CompetitorOption {
  /** The website compared (a host, no www). */
  domain: string;
  name: string | null;
  cid: string | null;
  from: "map" | "watched" | "typed";
  /** Share of scanned points where it's in the top 3 (0–1), on every latest scan. Null without a scan. */
  top3: number | null;
  /** Average rank over all scanned points, not found counted as 21. Null without a scan. */
  atrp: number | null;
  /** The scanned keywords where it's in the top 3 at least once. */
  keywords: string[];
}

interface Tally {
  place: Place;
  ranks: number;
  points: number;
  top3: number;
  keywords: Set<string>;
}

/**
 * How every place on the latest scans ranks: top-3 share and average rank over all scanned points
 * (not found = 21, as for ATRP), best first. The business itself is left out.
 */
export function rankPlaces(grids: GridView[], ownCid: string): { place: Place; top3: number; atrp: number; keywords: string[] }[] {
  const all = new Map<string, Tally>();
  const total = grids.reduce((n, g) => n + g.points.length, 0);
  if (!total) return [];
  for (const g of grids) {
    for (const point of g.points) {
      point.forEach((cid, i) => {
        if (cid === ownCid) return;
        const place = g.places.get(cid) ?? all.get(cid)?.place;
        if (!place) return;
        const t = all.get(cid) ?? { place, ranks: 0, points: 0, top3: 0, keywords: new Set<string>() };
        t.ranks += i + 1;
        t.points += 1;
        if (i < 3) {
          t.top3 += 1;
          t.keywords.add(g.keyword);
        }
        all.set(cid, t);
      });
    }
  }
  return [...all.values()]
    .map((t) => ({ place: t.place, top3: t.top3 / total, atrp: (t.ranks + (total - t.points) * NOT_FOUND_RANK) / total, keywords: [...t.keywords] }))
    .sort((a, b) => b.top3 - a.top3 || a.atrp - b.atrp || a.place.name.localeCompare(b.place.name));
}

/** The competitor choices: the best on the map first, then the watched ones, then the typed ones. One per website. */
export function competitorOptions(input: { grids: GridView[]; ownCid: string; ownDomain: string | null; watched: string[]; places: Place[]; typed?: string[] }): CompetitorOption[] {
  const own = input.ownDomain?.toLowerCase() ?? null;
  const out: CompetitorOption[] = [];
  const seen = new Set<string>();
  const push = (o: CompetitorOption) => {
    if (!o.domain || o.domain === own || seen.has(o.domain)) return;
    seen.add(o.domain);
    out.push(o);
  };
  const ranked = rankPlaces(input.grids, input.ownCid);
  const byCid = new Map(ranked.map((r) => [r.place.cid, r]));
  for (const r of ranked) {
    if (r.place.domain) push({ domain: r.place.domain, name: r.place.name, cid: r.place.cid, from: "map", top3: r.top3, atrp: r.atrp, keywords: r.keywords });
  }
  const known = new Map(input.places.map((p) => [p.cid, p]));
  for (const g of input.grids) for (const [cid, p] of g.places) if (!known.has(cid)) known.set(cid, p);
  for (const cid of input.watched) {
    const p = known.get(cid);
    const r = byCid.get(cid);
    if (p?.domain) push({ domain: p.domain, name: p.name, cid, from: "watched", top3: r?.top3 ?? null, atrp: r?.atrp ?? null, keywords: r?.keywords ?? [] });
  }
  for (const d of input.typed ?? []) {
    const domain = hostOf(d);
    if (domain) push({ domain, name: null, cid: null, from: "typed", top3: null, atrp: null, keywords: [] });
  }
  return out;
}

/** A keyword scanned on the map where you're outside the top 3 at most points while others hold them. */
export interface MapPackGap {
  keyword: string;
  runId: string;
  at: string;
  points: number;
  /** Points where you're 4th or lower, or not in the top 20. */
  outside: number;
  /** Your share of points in the top 3 (0–1): SoLV. */
  solv: number;
  /** Who holds the top 3 where you don't, most often first (at most 3). */
  holders: { cid: string; name: string; domain: string | null; points: number }[];
}

/** One gap per scanned keyword (its latest scan) where you're outside the top 3 at more than half the points. */
export function mapPackGaps(grids: GridView[], ownCid: string): MapPackGap[] {
  const out: MapPackGap[] = [];
  for (const g of grids) {
    let outside = 0;
    const holders = new Map<string, number>();
    for (const point of g.points) {
      const at = point.indexOf(ownCid);
      if (at >= 0 && at < 3) continue;
      outside += 1;
      for (const cid of point.slice(0, 3)) if (cid !== ownCid) holders.set(cid, (holders.get(cid) ?? 0) + 1);
    }
    if (outside * 2 <= g.points.length || !holders.size) continue;
    out.push({
      keyword: g.keyword,
      runId: g.runId,
      at: g.at,
      points: g.points.length,
      outside,
      solv: (g.points.length - outside) / g.points.length,
      holders: [...holders]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([cid, points]) => {
          const p = g.places.get(cid);
          return { cid, name: p?.name ?? "A business without a name", domain: p?.domain ?? null, points };
        }),
    });
  }
  return out.sort((a, b) => a.solv - b.solv || b.outside - a.outside || a.keyword.localeCompare(b.keyword));
}

/** The newest finished grid run per keyword, newest first, at most `max`. Takes run summaries (newest first). */
export function latestGridRuns<T extends { id: string; label: string; status: string; kind: string }>(runs: T[], max = 10): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of runs) {
    if (r.kind !== "grid" || r.status !== "done") continue;
    const key = r.label.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= max) break;
  }
  return out;
}
