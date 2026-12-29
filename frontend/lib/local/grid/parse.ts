/**
 * Reading DataForSEO answers for the Local map pages. Client-safe (no server imports), so tests and pages
 * can use them. Each reader takes what the real API sends (docs.dataforseo.com), never a field only the
 * sample has, and keeps working when a field is missing.
 */

import { placeOf } from "../place";
import type { Place } from "../types";
import { GRID_DEPTH, NO_CID } from "./types";

type Item = Record<string, unknown>;
const record = (v: unknown): Item => (v && typeof v === "object" && !Array.isArray(v) ? (v as Item) : {});
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

/** A task's first result object, whether given the result array or the object itself. */
const firstResult = (result: unknown): Item => record(Array.isArray(result) ? result[0] : result);

/**
 * One point's Maps answer (serp/google/maps, `result[0]`): the places' cids by rank, and the places
 * themselves. Only `maps_search` items count (paid ads aren't ranks). Each item keeps its own rank (its
 * `rank_group`, or its place in the list when that's missing), so an item without a cid, or a place
 * listed twice, never moves the ones after it up: that rank holds NO_CID. A place keeps its first (best)
 * rank. Ranks past GRID_DEPTH are left out.
 */
export function parseMaps(result: unknown): { cids: string[]; places: Place[] } {
  const items = firstResult(result).items;
  const maps = (Array.isArray(items) ? items : []).map(record).filter((item) => item.type === undefined || item.type === "maps_search");
  const slots: (string | undefined)[] = [];
  const places: Place[] = [];
  maps.forEach((item, i) => {
    const given = num(item.rank_group);
    const rank = given !== null && Number.isInteger(given) && given >= 1 ? given : i + 1;
    if (rank > GRID_DEPTH || slots[rank - 1] !== undefined) return;
    const place = placeOf(item);
    if (!place || places.some((p) => p.cid === place.cid)) return;
    slots[rank - 1] = place.cid;
    places.push(place);
  });
  // Ranks Google filled with an unmatched place, below a matched one, keep their number.
  const cids = Array.from({ length: slots.length }, (_, i) => slots[i] ?? NO_CID);
  return { cids, places };
}

/** Business Listings search (`result[0] = { total_count, count, items }`): the places and how many exist in all. */
export function parseListings(result: unknown): { total: number | null; places: Place[] } {
  const r = firstResult(result);
  const items = Array.isArray(r.items) ? r.items : [];
  const places: Place[] = [];
  for (const raw of items) {
    const place = placeOf(raw);
    if (place && !places.some((p) => p.cid === place.cid)) places.push(place);
  }
  return { total: num(r.total_count), places };
}

/** A Business Listings category id ("Dentist" → "dentist", "Pizza restaurant" → "pizza_restaurant"). */
export const categoryIdOf = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type Day = (typeof DAYS)[number];

/** What My Business Info adds to a competitor's card. Every string came from Google and the business: untrusted, shown as text. */
export interface ProfileDetails {
  place: Place;
  description: string | null;
  /** Reviews per star, "1" to "5". */
  ratingDistribution: Record<string, number> | null;
  /** What reviews talk about, most mentioned first. */
  topics: { name: string; count: number }[];
  /** Attribute groups ("accessibility", "payments" …) with what the business has and lacks. */
  attributes: { group: string; has: string[]; lacks: string[] }[];
  /** Opening hours per day; null when Google doesn't show any. An empty list is closed all day. */
  hours: Partial<Record<Day, { open: string; close: string }[]>> | null;
  /** How busy it usually is, per day and hour (0–100). */
  popular: Partial<Record<Day, { hour: number; value: number }[]>> | null;
  peopleAlsoSearch: { cid: string | null; name: string; rating: number | null; reviews: number | null }[];
  lastUpdated: string | null;
}

const hm = (t: unknown): string | null => {
  const o = record(t);
  const h = num(o.hour), m = num(o.minute);
  return h === null ? null : `${String(h).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`;
};

/** "has_wheelchair_accessible_entrance" → "Wheelchair accessible entrance". */
export const attributeWords = (id: string): string => {
  const words = id.replace(/^(has|is|offers|serves|accepts|pay|welcomes)_/, (m) => (m === "pay_" ? "pay " : "")).replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : id;
};

/** My Business Info (`result[0].items[0]`, a google_business_info item) → the card's details, or null when there's no profile. */
export function parseBusinessInfo(result: unknown): ProfileDetails | null {
  const r = firstResult(result);
  const items = Array.isArray(r.items) ? r.items : [];
  const item = record(items.find((i) => record(i).type === undefined || record(i).type === "google_business_info") ?? items[0]);
  const place = placeOf(item);
  if (!place) return null;

  const dist = record(item.rating_distribution);
  const ratingDistribution = Object.keys(dist).length
    ? Object.fromEntries(["1", "2", "3", "4", "5"].map((k) => [k, Math.max(0, num(dist[k]) ?? 0)]))
    : null;

  const topicsRaw = record(item.place_topics);
  const topics = Object.entries(topicsRaw)
    .map(([name, count]) => ({ name, count: num(count) ?? 0 }))
    .filter((t) => t.name && t.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 24);

  const attrs = record(item.attributes);
  const has = record(attrs.available_attributes), lacks = record(attrs.unavailable_attributes);
  const groups = [...new Set([...Object.keys(has), ...Object.keys(lacks)])];
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter((s): s is string => !!s).map(attributeWords) : []);
  const attributes = groups.map((group) => ({ group: attributeWords(group), has: list(has[group]), lacks: list(lacks[group]) })).filter((g) => g.has.length || g.lacks.length);

  const table = record(record(record(item.work_time).work_hours).timetable);
  let hours: ProfileDetails["hours"] = null;
  if (Object.keys(table).length) {
    hours = {};
    for (const day of DAYS) {
      const spans = table[day];
      if (spans === undefined) continue;
      hours[day] = (Array.isArray(spans) ? spans : [])
        .map((s) => ({ open: hm(record(s).open), close: hm(record(s).close) }))
        .filter((s): s is { open: string; close: string } => !!s.open && !!s.close);
    }
  }

  const byDay = record(record(item.popular_times).popular_times_by_day);
  let popular: ProfileDetails["popular"] = null;
  if (Object.keys(byDay).length) {
    popular = {};
    for (const day of DAYS) {
      const slots = byDay[day];
      if (!Array.isArray(slots)) continue;
      popular[day] = slots
        .map((s) => ({ hour: num(record(record(s).time).hour), value: num(record(s).popular_index) }))
        .filter((s): s is { hour: number; value: number } => s.hour !== null && s.value !== null)
        .map((s) => ({ hour: s.hour, value: Math.max(0, Math.min(100, s.value)) }));
    }
  }

  const also = Array.isArray(item.people_also_search) ? item.people_also_search : [];
  const peopleAlsoSearch = also
    .map((raw) => {
      const o = record(raw);
      const rating = record(o.rating);
      const name = text(o.title);
      return name ? { cid: text(o.cid) ?? (typeof o.cid === "number" ? String(o.cid) : null), name, rating: num(rating.value), reviews: num(rating.votes_count) } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .slice(0, 12);

  return { place, description: text(item.description), ratingDistribution, topics, attributes, hours, popular, peopleAlsoSearch, lastUpdated: text(item.last_updated_time) };
}
