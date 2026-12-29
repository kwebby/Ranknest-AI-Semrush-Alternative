/**
 * The made-up DataForSEO local endpoints, answered from ./local-world.ts:
 *
 * - serp/google/maps: live (/live/advanced) and queued (task_post, tasks_ready, task_get/advanced/{id}).
 * - business_data/business_listings/search/live.
 * - business_data/google/my_business_info: live and queued (task_get/{id}, without /advanced).
 * - business_data/google/reviews: queued only (task_post, tasks_ready, task_get/{id}).
 *
 * Fields are DataForSEO's, as its docs list them. ../dataforseo.ts sends these paths here and runs the queue.
 */
import { BUSINESS_INFO_PRICE, BUSINESS_LISTINGS_PRICE, GOOGLE_MAPS_PRICE, GOOGLE_REVIEWS_PRICE, type DfsQueue } from "@/lib/dataforseo/prices";
import { sampleNow, seeded } from "../../world";
import { bad, listProblem, missing, money, nothingFound, num, ok, page, stamp, str, strings, type Payload, type Task } from "./envelope";
import {
  addBusiness, addTown, allCities, byCid, candidates, cidOfPlaceId, cityNamed, COUNTRY_CODES, isCountry, km, mainCity, nameMatch, nearestCity, offsetOf, ratingOf, readQuery, scoreAt,
  type Biz, type City, type Country, type Query, CATEGORIES, businesses,
} from "./local-world";
import { reviewsOf, topicsOf } from "./local-reviews";
import { knownLocation, locationName } from "./places";

type Item = Record<string, unknown>;

export const LOCAL_QUEUED = ["serp/google/maps", "business_data/google/my_business_info", "business_data/google/reviews"];
const SORTS = ["newest", "highest_rating", "lowest_rating", "relevant"];

/** DataForSEO decodes the keyword: %## becomes a character, and + becomes a space. */
export const decodedKeyword = (v: unknown): string => {
  const text = str(v);
  try { return decodeURIComponent(text.replace(/\+/g, " ")).trim(); } catch { return text; }
};

/* ───────────────────────────── where a search is made from ───────────────────────────── */

export interface Where {
  lat: number; lng: number; zoom: number;
  /** The city it's in or near, and its country. */
  city: City | null; country: Country | null;
  /** True when the request named the city (location_name), so a made-up business goes there. */
  named: boolean;
  /** True when only a country was given. */
  countryOnly: boolean;
  /** The radius asked for, in km (Business Listings and Business Data coordinates). */
  radiusKm: number | null;
}

const COORD = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?)\s*(z|m|km)?)?\s*$/i;

/**
 * Reads location_coordinate, location_name or location_code. `kind` sets what a coordinate's third number is:
 * Maps a zoom (3z–21z), AI Mode a zoom (4z–18z), Business Data a radius, Business Listings a radius in km (1–100,000).
 */
export function whereOf(data: Payload, kind: "maps" | "ai_mode" | "business" | "listings" | "scraper"): Where | Task {
  const coordinate = str(data.location_coordinate);
  if (coordinate) {
    const m = COORD.exec(coordinate);
    if (!m) return missing("location_coordinate");
    const lat = Number(m[1]), lng = Number(m[2]), third = m[3] === undefined ? null : Number(m[3]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return missing("location_coordinate");
    let zoom = kind === "maps" ? 17 : kind === "ai_mode" ? 9 : 13, radiusKm: number | null = null;
    if (kind === "maps" || kind === "ai_mode") {
      if (third !== null) {
        const [lo, hi] = kind === "maps" ? [3, 21] : [4, 18];
        if (m[4]?.toLowerCase() !== "z" || !Number.isInteger(third) || third < lo || third > hi) return missing("location_coordinate");
        zoom = third;
      }
    } else if (third !== null) {
      if (kind === "listings" && (third < 1 || third > 100_000)) return missing("location_coordinate");
      // Business Data's radius (199 to 199,999), as its docs give it.
      if (kind === "business" && (third < 199 || third > 199_999)) return missing("location_coordinate");
      radiusKm = kind === "listings" ? third : third / 1000;
      zoom = radiusKm > 20 ? 11 : radiusKm > 5 ? 12 : 13;
    }
    const city = nearestCity({ lat, lng }, 60);
    return { lat, lng, zoom, city, country: city?.country ?? null, named: false, countryOnly: false, radiusKm };
  }
  let name = str(data.location_name);
  if (!name && typeof data.location_code === "number") {
    const c = allCities().find((x) => x.locationCode === data.location_code);
    name = c ? `${c.name},${c.region},${c.country}` : (locationName(data.location_code) ?? "");
    if (!name) return missing("location_code");
  }
  if (!name) return missing("location_name");
  const parts = name.split(",").map((p) => p.trim()).filter(Boolean), country = parts[parts.length - 1];
  if (!isCountry(country)) {
    // Somewhere DataForSEO knows, but this world has no businesses there.
    if (knownLocation(name)) return { lat: 0, lng: 0, zoom: 12, city: null, country: null, named: parts.length > 1, countryOnly: parts.length === 1, radiusKm: null };
    return missing("location_name");
  }
  if (parts.length === 1) { const c = mainCity(country); return { lat: c.lat, lng: c.lng, zoom: 12, city: c, country, named: false, countryOnly: true, radiusKm: null }; }
  const city = cityNamed(parts[0], country) ?? addTown(parts[0], parts.length > 2 ? parts[1] : "", country);
  return { lat: city.lat, lng: city.lng, zoom: 13, city, country, named: true, countryOnly: false, radiusKm: null };
}

/* ───────────────────────────── searching ───────────────────────────── */

export interface Found { query: Query; items: Biz[]; centre: { lat: number; lng: number }; zoom: number }
const NOTHING = /^(no results|zzz+)$/i;

/**
 * Google Maps for a search from a place: businesses named in the search first, then the category's businesses
 * ranked from the centre. A name nobody has, searched with a town, becomes a business there (unless `invent` is false).
 */
export function search(keyword: string, where: Where, depth: number, invent = true): Found {
  const query = readQuery(keyword, where.city, where.country);
  let centre = { lat: where.lat, lng: where.lng }, zoom = where.zoom;
  if (NOTHING.test(keyword.trim()) || !where.country) return { query, items: [], centre, zoom };
  // A neighbourhood or town in the search moves the search there, unless it's made from close by.
  if (query.area && km(centre, query.area) > 2) { centre = { lat: query.area.lat, lng: query.area.lng }; zoom = Math.max(zoom, 15); }
  else if (query.town && km(centre, query.town) > 15) { centre = { lat: query.town.lat, lng: query.town.lng }; zoom = Math.min(zoom, 13); }
  const home = query.town ?? where.city;

  // Businesses named in the search: in its town, or anywhere in the country when it names none.
  let named: Biz[] = [];
  if (query.leftover.length || !query.category) {
    const cities = query.town ? [query.town] : where.named && where.city ? [where.city] : allCities().filter((c) => c.country === where.country && (where.countryOnly || km(centre, c) < 60));
    const scored = cities.flatMap((c) => CATEGORIES.flatMap((cat) => businesses(c, cat))).map((b) => ({ b, m: nameMatch(b, query) })).filter((x) => x.m > 0);
    named = scored.sort((x, y) => y.m - x.m || km(centre, x.b) - km(centre, y.b)).map((x) => x.b);
    const madeUpTown = home && (query.town || where.named || where.countryOnly) ? home : null;
    if (!named.length && query.leftover.length && invent && madeUpTown && query.asName.length >= 2) named = [addBusiness(query.asName, madeUpTown, query.category)];
  } else {
    named = candidates(query, centre).filter((b) => nameMatch(b, query) > 0);
  }
  if (named.length && !(query.area || query.town) && where.countryOnly) centre = { lat: named[0].lat, lng: named[0].lng };

  const ranked = query.category
    ? candidates(query, centre).filter((b) => !named.includes(b)).map((b) => ({ b, s: scoreAt(b, query, centre, zoom) })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s).map((x) => x.b)
    : [];
  // About 20 places for a category, as Google Maps lists them.
  const cap = 20 + Math.floor(seeded(`cap|${query.category?.id ?? ""}|${home?.id ?? ""}`) * 4);
  return { query, items: [...named, ...ranked].slice(0, Math.min(depth, named.length + Math.min(cap, ranked.length))), centre, zoom };
}

/* ───────────────────────────── what each place looks like ───────────────────────────── */

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const time = (minutes: number) => ({ hour: Math.floor(minutes / 60) % 24, minute: minutes % 60 });

/** Opening hours as DataForSEO gives them, and whether it's open right now in its own time zone. */
export function workHours(b: Biz, now = sampleNow()): Item {
  const local = new Date(now.getTime() + offsetOf(b.city.zone, now) * 3_600_000), day = local.getUTCDay(), minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const today = b.hours.days[day], open = !!today && minute >= today[0] && minute < today[1];
  return {
    timetable: Object.fromEntries(DAYS.map((d, i) => { const h = b.hours.days[i]; return [d, h ? [{ open: time(h[0]), close: time(h[1]) }] : null]; })),
    current_status: open ? "open" : "close",
  };
}

const addressInfo = (b: Biz): Item => ({ borough: b.area.name, address: b.line, city: b.city.name, zip: b.zip, region: b.city.region, country_code: COUNTRY_CODES[b.city.country].iso });
const ratingItem = (b: Biz): Item => { const r = ratingOf(b); return { rating_type: "Max5", value: r.value, votes_count: r.votes, rating_max: 5 }; };
const hostOfUrl = (b: Biz): string | null => (b.url ? new URL(b.url).hostname : null);

export function mapsItem(b: Biz, rank: number, query: Query | null): Item {
  const r = ratingOf(b);
  const said = query?.service && b.services.includes(query.service) && seeded(`justify|${b.cid}|${query.service}`) < 0.5;
  return {
    type: "maps_search", rank_group: rank, rank_absolute: rank, domain: hostOfUrl(b), title: b.name, original_title: null, url: b.url,
    contact_url: null, contributor_url: null, book_online_url: b.url && ["dentist", "hair-salon", "barber", "nail-salon", "chiropractor", "vet"].includes(b.category.id) ? `${b.url}book` : null,
    rating: { rating_type: "Max5", value: r.value, votes_count: r.votes, rating_max: 5 }, hotel_rating: null, price_level: b.price, rating_distribution: r.distribution,
    snippet: `${b.line}, ${b.area.name.replace(/ CBD$/, "")}`, address: b.address, address_info: addressInfo(b), place_id: b.placeId, phone: b.phone, main_image: null, total_photos: b.photos,
    category: b.primary, additional_categories: b.extra.length ? b.extra : null, category_ids: b.ids, work_hours: workHours(b), feature_id: b.featureId, cid: b.cid,
    latitude: b.lat, longitude: b.lng, is_claimed: b.claimed, local_justifications: said ? [{ type: "review", text: `"Great experience with ${query!.service}."` }] : null, is_directory_item: false,
  };
}

function attributes(b: Biz): Item {
  const r = (n: string) => seeded(`attr|${b.cid}|${n}`), yes: Record<string, string[]> = {}, no: Record<string, string[]> = {};
  const add = (group: string, name: string, share: number) => { (r(name) < share ? (yes[group] ??= []) : (no[group] ??= [])).push(name); };
  add("accessibility", "has_wheelchair_accessible_entrance", 0.85); add("accessibility", "has_wheelchair_accessible_parking", 0.6); add("accessibility", "has_wheelchair_accessible_restroom", 0.55);
  add("payments", "pay_credit_card", 0.97); add("payments", "pay_debit_card", 0.9); add("payments", "pay_mobile_nfc", 0.6);
  add("amenities", "has_restroom", 0.8);
  const food = ["restaurant", "coffee", "bakery"].includes(b.category.id), visit = ["plumber", "electrician", "hvac", "locksmith", "roofing", "cleaning"].includes(b.category.id);
  if (food) { add("service_options", "serves_dine_in", 0.95); add("service_options", "has_takeout", 0.9); add("service_options", "has_delivery", 0.55); add("service_options", "has_seating_outdoors", 0.5); add("amenities", "has_wi_fi", b.category.id === "coffee" ? 0.9 : 0.4); }
  else if (visit) { add("service_options", "has_onsite_services", 1); add("service_options", "has_online_estimates", 0.6); }
  else { add("planning", "requires_appointments", ["dentist", "lawyer", "chiropractor", "vet", "pet-groomer"].includes(b.category.id) ? 0.9 : 0.3); add("service_options", "has_online_appointments", b.url ? 0.7 : 0); }
  if (b.kids) (yes.crowd ??= []).push("is_good_for_kids");
  return { available_attributes: yes, unavailable_attributes: Object.keys(no).length ? no : null };
}

function popularTimes(b: Biz): Item {
  const peak: Record<string, number[]> = { coffee: [8, 13], bakery: [9, 12], restaurant: [12.5, 19.5], gym: [7, 18], "car-wash": [11, 16], vet: [9, 17] };
  const peaks = peak[b.category.id] ?? [10.5, 15], out: Record<string, Item[] | null> = {};
  DAYS.forEach((d, i) => {
    const h = b.hours.days[i];
    if (!h) { out[d] = null; return; }
    const hours: Item[] = [];
    for (let hour = Math.floor(h[0] / 60); hour < Math.ceil(h[1] / 60) && hour < 24; hour += 1) {
      const busy = peaks.reduce((n, p) => n + Math.exp(-(((hour - p) / 1.8) ** 2)), 0) * (i === 0 || i === 6 ? 0.85 : 1);
      hours.push({ time: { hour, minute: 0 }, popular_index: Math.max(0, Math.min(100, Math.round(busy * 70 + (seeded(`busy|${b.cid}|${d}|${hour}`) - 0.5) * 20))) });
    }
    out[d] = hours;
  });
  return { popular_times_by_days: out };
}

/** The same kind of business nearby, as Google's "People also search for". */
function alsoSearch(b: Biz): Item[] {
  return businesses(b.city, b.category).filter((x) => x.cid !== b.cid).sort((x, y) => km(b, x) - km(b, y)).slice(0, 5)
    .map((x) => ({ cid: x.cid, feature_id: x.featureId, title: x.name, rating: ratingItem(x) }));
}

/** The fields business_listing and google_business_info share. */
function profile(b: Biz, now = sampleNow()): Item {
  const r = ratingOf(b);
  return {
    title: b.name, original_title: null, description: b.description, category: b.primary, category_ids: b.ids, additional_categories: b.extra.length ? b.extra : null,
    cid: b.cid, feature_id: b.featureId, address: b.address, address_info: addressInfo(b), place_id: b.placeId, phone: b.phone, url: b.url, domain: hostOfUrl(b),
    logo: null, main_image: null, total_photos: b.photos, snippet: `${b.line}, ${b.area.name.replace(/ CBD$/, "")}`, latitude: b.lat, longitude: b.lng, is_claimed: b.claimed,
    attributes: attributes(b), place_topics: topicsOf(b, r.votes), rating: ratingItem(b), hotel_rating: null, price_level: b.price, rating_distribution: r.distribution,
    people_also_search: alsoSearch(b), work_time: { work_hours: workHours(b, now) }, popular_times: popularTimes(b), local_business_links: null,
    contact_info: [{ type: "telephone", value: b.phone, source: "google" }], check_url: `https://www.google.com/maps?cid=${b.cid}`,
    last_updated_time: stamp(new Date(now.getTime() - Math.round(seeded(`updated|${b.cid}|${Math.floor(now.getTime() / 86_400_000)}`) * 30) * 3_600_000)),
  };
}

export const listingItem = (b: Biz): Item => ({ type: "business_listing", ...profile(b), first_seen: stamp(new Date(b.curve.start)) });
export const infoItem = (b: Biz): Item => ({
  type: "google_business_info", ...profile(b), contributor_url: null, book_online_url: null, is_directory_item: false, directory: null,
  services: b.services.length ? b.services.map((s) => ({ name: s.replace(/^./, (c) => c.toUpperCase()), description: null, price: null })) : null,
});

/* ───────────────────────────── the endpoints ───────────────────────────── */

const header = (keyword: string, type: string, country: Country | null, data: Payload): Item => ({
  keyword, type, se_domain: "google.com", location_code: country ? COUNTRY_CODES[country].code : null, language_code: str(data.language_code) || "en", datetime: stamp(sampleNow()),
});

function maps(data: Payload, how: DfsQueue): Task {
  const keyword = decodedKeyword(data.keyword);
  if (!keyword || keyword.length > 700) return missing("keyword");
  const depth = num(data.depth, 100);
  if (depth < 1 || depth > 700) return missing("depth");
  const where = whereOf(data, "maps");
  if ("code" in where) return where;
  const price = GOOGLE_MAPS_PRICE[how] * Math.ceil(depth / 100), found = search(keyword, where, depth, data.search_places !== false);
  if (!found.items.length) return nothingFound(price);
  const items = found.items.map((b, i) => mapsItem(b, i + 1, found.query));
  return ok([{
    ...header(keyword, "maps", where.country, data), check_url: `https://www.google.com/maps/search/${encodeURIComponent(keyword)}/@${found.centre.lat.toFixed(7)},${found.centre.lng.toFixed(7)},${found.zoom}z?hl=${str(data.language_code) || "en"}`,
    spell: null, refinement_chips: null, item_types: ["maps_search"], se_results_count: 0, items_count: items.length, items,
  }], price);
}

/** The business a Business Data task asks about: `cid:<id>`, `place_id:<id>`, a cid or place id field, or a name. */
function businessFor(data: Payload, where: Where | null): Biz | null {
  const keyword = decodedKeyword(data.keyword), cid = str(data.cid) || (/^cid:\s*(\d+)$/i.exec(keyword)?.[1] ?? ""), placeId = str(data.place_id) || (/^place_id:\s*(\S+)$/i.exec(keyword)?.[1] ?? "");
  if (cid) return byCid(cid) ?? null;
  if (placeId) { const c = cidOfPlaceId(placeId); return c ? byCid(c) ?? null : null; }
  if (!keyword || !where) return null;
  return search(keyword, where, 1).items[0] ?? null;
}

/** A Business Data task's place, or null when it gives none (a cid needs none; a name is then looked for in the US). */
function businessWhere(data: Payload): Where | Task | null {
  if (!str(data.location_coordinate) && !str(data.location_name) && typeof data.location_code !== "number") return null;
  return whereOf(data, "business");
}

function info(data: Payload, how: DfsQueue): Task {
  const keyword = decodedKeyword(data.keyword);
  if (!keyword || keyword.length > 700) return missing("keyword");
  const where = businessWhere(data);
  if (where && "code" in where) return where;
  const price = BUSINESS_INFO_PRICE[how], b = businessFor(data, where ?? defaultWhere());
  if (!b) return nothingFound(price);
  return ok([{ ...header(keyword, "business_info", where?.country ?? b.city.country, data), check_url: `https://www.google.com/maps?cid=${b.cid}`, item_types: ["google_business_info"], items_count: 1, items: [infoItem(b)] }], price);
}

const defaultWhere = (): Where => { const c = mainCity("United States"); return { lat: c.lat, lng: c.lng, zoom: 12, city: c, country: c.country, named: false, countryOnly: true, radiusKm: null }; };
const reviewDepth = (data: Payload): number => num(data.depth, 10);
const reviewsPrice = (data: Payload, how: Exclude<DfsQueue, "live">): number => GOOGLE_REVIEWS_PRICE[how] * Math.ceil(reviewDepth(data) / 10);

function reviews(data: Payload, how: DfsQueue): Task {
  if (how === "live") return bad(40400, "Not Found.");
  const keyword = decodedKeyword(data.keyword), depth = reviewDepth(data), sortBy = str(data.sort_by) || "relevant";
  const where = businessWhere(data);
  if (where && "code" in where) return where;
  const price = reviewsPrice(data, how), b = businessFor(data, where ?? defaultWhere());
  if (!b) return nothingFound(price);
  const r = ratingOf(b), items = reviewsOf(b, sortBy, depth);
  return ok([{
    ...header(keyword || b.name, "reviews", where?.country ?? b.city.country, data), check_url: `https://www.google.com/maps?cid=${b.cid}`,
    title: b.name, sub_title: b.address, rating: { rating_type: "Max5", value: r.value, votes_count: r.votes, rating_max: 5 }, feature_id: b.featureId, place_id: b.placeId, cid: b.cid,
    reviews_count: r.votes, item_types: items.length ? ["google_reviews_search"] : [], items_count: items.length, items,
  }], price);
}

/** Business Listings: filters by category, title, description and a circle, then DataForSEO's filters, sorting and paging. */
function listings(data: Payload): Task {
  const problem = listProblem(data);
  if (problem) return problem;
  let where: Where | null = null;
  if (str(data.location_coordinate)) { const w = whereOf(data, "listings"); if ("code" in w) return w; where = w; }
  const wanted = strings(data.categories).map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  const title = str(data.title).toLowerCase(), description = str(data.description).toLowerCase();
  if (wanted.length > 10) return missing("categories");
  const cities = where ? allCities().filter((c) => km(where!, c) < (where!.radiusKm ?? 10) + 40) : allCities();
  // Only the categories that can hold one of the ids asked for are worked out.
  const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const cats = wanted.length ? CATEGORIES.filter((cat) => wanted.some((w) => [cat.name, cat.ukName ?? "", cat.id, ...cat.extra, ...(cat.cuisines ?? []).map((cu) => cu.name)].map(snake).includes(w) || (cat.id === "lawyer" && /attorney|lawyer|solicitor/.test(w)))) : CATEGORIES;
  let all = cities.flatMap((c) => cats.flatMap((cat) => businesses(c, cat)));
  if (wanted.length) all = all.filter((b) => b.ids.some((id) => wanted.includes(id)) || wanted.includes(snake(b.category.id)));
  if (where) all = all.filter((b) => km(where!, b) <= where!.radiusKm!);
  if (title) all = all.filter((b) => b.name.toLowerCase().includes(title));
  if (description) all = all.filter((b) => b.description.toLowerCase().includes(description));
  if (typeof data.is_claimed === "boolean") all = all.filter((b) => b.claimed === data.is_claimed);
  // Nearest first when there's a place, as a list of neighbours reads best.
  if (where) all = [...all].sort((a, b) => km(where!, a) - km(where!, b));
  const token = str(data.offset_token), from = /^off:(\d+)$/.exec(Buffer.from(token || "", "base64").toString("utf8"))?.[1];
  const p = page(all.map(listingItem), { ...data, offset: from !== undefined ? Number(from) : data.offset }, 100);
  const next = p.offset + p.items.length < p.total ? Buffer.from(`off:${p.offset + p.items.length}`).toString("base64") : null;
  return ok([{ total_count: p.total, count: p.items.length, offset: p.offset, offset_token: next, items: p.items }], BUSINESS_LISTINGS_PRICE.perTask + BUSINESS_LISTINGS_PRICE.perItem * p.items.length);
}

/** Whether a path is one of these endpoints. */
export const isLocal = (path: string[]): boolean => {
  const at = path.slice(0, 3).join("/");
  return at === "serp/google/maps" || at === "business_data/business_listings/search" || at === "business_data/google/my_business_info" || at === "business_data/google/reviews";
};

/** Answers one local task. `how` is how it was asked for, which sets its price. */
export function local(path: string[], data: Payload, how: DfsQueue): Task | undefined {
  switch (path.slice(0, 3).join("/")) {
    case "serp/google/maps": return maps(data, how);
    case "business_data/business_listings/search": return how === "live" ? listings(data) : bad(40400, "Not Found.");
    case "business_data/google/my_business_info": return info(data, how);
    case "business_data/google/reviews": return reviews(data, how);
    default: return undefined;
  }
}

/** What a queued local task costs when it's posted. */
export function localPrice(base: string, data: Payload): number {
  const how = data.priority === 2 ? "priority" : "standard";
  if (base === "serp/google/maps") return money(GOOGLE_MAPS_PRICE[how] * Math.ceil(num(data.depth, 100) / 100));
  if (base === "business_data/google/my_business_info") return BUSINESS_INFO_PRICE[how];
  return money(reviewsPrice(data, how));
}

/** The checks DataForSEO makes when a local task is posted. */
export function localProblem(base: string, data: Payload): Task | null {
  if (base === "business_data/google/reviews") {
    if (!decodedKeyword(data.keyword) && !str(data.cid) && !str(data.place_id)) return missing("keyword");
    const depth = reviewDepth(data);
    if (!Number.isInteger(depth) || depth < 1 || depth > 4490) return missing("depth");
    if (data.sort_by !== undefined && !SORTS.includes(str(data.sort_by))) return missing("sort_by");
  } else {
    const keyword = decodedKeyword(data.keyword);
    if (!keyword || keyword.length > 700) return missing("keyword");
    if (base === "serp/google/maps") { const depth = num(data.depth, 100); if (depth < 1 || depth > 700) return missing("depth"); }
  }
  if (base === "serp/google/maps") { const w = whereOf(data, "maps"); return "code" in w ? w : null; }
  const w = businessWhere(data);
  return w && "code" in w ? w : null;
}
