/**
 * A local business's own website, read from the user's Search Console and Analytics (free, read-only,
 * the scopes the app already has). Pure and client-safe: the rules live here so they can be tested and
 * shown, and the server (app/api/local/website, app/api/local/properties) only gathers the inputs.
 *
 *   matchPlaces      Maps results against a property: its website domain first, then its brand name
 *   localTermsOf     what makes a search "local" for this business (its town, region, postcode, categories)
 *   localReasons     why one search is local, or [] when it isn't
 *   isMapsVisit      THE rule for an Analytics visit from Google Maps or the business profile (below)
 *   weeksOf          Analytics days → 12 full weeks ending on the window's last day
 *   gscPartOf, gaPartOf   the two halves of GET /api/local/website, each with its own empty state
 */

/* ───────────────────────────── properties and sites ───────────────────────────── */

/** "sc-domain:example.com" → "example.com", "https://www.shop.example.com/" → "shop.example.com". null for app and platform properties. */
export function hostOfProperty(siteUrl: string): string | null {
  const v = siteUrl.trim();
  if (v.startsWith("sc-domain:")) return v.slice(10).toLowerCase().replace(/^www\./, "") || null;
  if (!/^https?:\/\//i.test(v)) return null;
  try {
    return new URL(v).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** A host from a domain or an address, without "www.". */
export function hostOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * Whether two hosts are the same site: "same" when equal, "related" when one is inside the other
 * (shop.example.com and example.com), null otherwise.
 */
export function sameSite(a: string | null | undefined, b: string | null | undefined): "same" | "related" | null {
  const x = hostOf(a), y = hostOf(b);
  if (!x || !y) return null;
  if (x === y) return "same";
  return x.endsWith(`.${y}`) || y.endsWith(`.${x}`) ? "related" : null;
}

/** The words of a name, lower case, without punctuation or a trailing plural "s" ("Outdoors" = "outdoor"). */
export function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/'s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}
const STOP = new Set(["the", "and", "of", "at", "in", "on", "for", "co", "inc", "llc", "ltd", "com"]);

/** A place's name matches a brand when every word of the brand is in it ("Example Outdoors" matches "Example Outdoors Austin"). */
export function nameMatches(placeName: string, brands: readonly string[]): boolean {
  const have = new Set(nameWords(placeName));
  return brands.some((brand) => {
    const want = nameWords(brand);
    return want.length > 0 && want.every((w) => have.has(w));
  });
}

export type PlaceMatchKind = "domain" | "name" | null;

/**
 * Maps results against a property. A result whose website is the property's site comes first ("domain":
 * Google itself links the two), then one whose name carries the property's brand ("name": a guess), then
 * the rest in Google's order. A domain match always beats a name match, wherever each was in the list.
 */
export function matchPlaces<P extends { name: string; domain: string | null; url?: string | null }>(
  places: readonly P[],
  site: { host: string | null; brands: readonly string[] },
): { place: P; match: PlaceMatchKind }[] {
  const rank = (m: PlaceMatchKind) => (m === "domain" ? 0 : m === "name" ? 1 : 2);
  return places
    .map((place, i) => {
      const domain = place.domain ?? hostOf(place.url ?? null);
      const match: PlaceMatchKind = site.host && sameSite(domain, site.host) ? "domain" : nameMatches(place.name, site.brands) ? "name" : null;
      return { place, match, i };
    })
    .sort((a, b) => rank(a.match) - rank(b.match) || a.i - b.i)
    .map(({ place, match }) => ({ place, match }));
}

/* ───────────────────────────── hints for the Maps search ───────────────────────────── */

export type HintSource = "brand-voice" | "knowledge-base" | "search-console" | "domain";
export const HINT_SOURCE_WORD: Record<HintSource, string> = {
  "brand-voice": "Brand Voice",
  "knowledge-base": "Knowledge Base",
  "search-console": "Search Console",
  domain: "Site address",
};

export interface Hint {
  text: string;
  from: HintSource;
}

/** What the app knows about a property's business, for free, to start the Maps search with. */
export interface PropertyHints {
  property: string;
  host: string | null;
  brands: Hint[];
  towns: Hint[];
  /** A country the Maps search understands ("United States"), when an address said which. */
  country: string | null;
  /** The Maps search to start with: brand and town. */
  query: string;
}

/** The part of a host a brand would use: "example.com" → "example", "kelmio-studio.co.uk" → "kelmio-studio". */
export function domainLabel(host: string | null): string | null {
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length < 2) return host;
  const twoPart = /^(co|com|org|net|gov|ac|edu)$/.test(parts[parts.length - 2]) && parts.length >= 3;
  return parts[parts.length - (twoPart ? 3 : 2)] || null;
}

const titleCase = (s: string) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The brand in a page title: "Example Outdoors: gear for every trail" → "Example Outdoors". */
export function brandFromTitle(title: string, host: string | null): string | null {
  const parts = title.split(/\s+[|–—·-]\s+|:\s+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const label = domainLabel(host);
  const named = label ? parts.find((p) => squash(p).includes(squash(label)) || squash(label).includes(squash(p))) : undefined;
  const pick = named ?? (parts[0].split(/\s+/).length <= 4 ? parts[0] : null);
  return pick && pick.length <= 60 ? pick : null;
}

/** Words a branded search adds that aren't part of the name. */
const BRAND_EXTRA = /\b(reviews?|store locator|locations?|warranty|discount|coupon|codes?|login|sign in|near me|hours|phone|number|address|contact|jobs?|careers?|outlet|sale|online|shop|website|app)\b.*$/;

/**
 * Brand names from the site's own searches: queries that contain the domain's name ("example outdoor"
 * for example.com), most clicks first, without the domain itself or what a search adds to a name.
 */
export function brandsFromQueries(rows: readonly { query: string; clicks: number }[], host: string | null, max = 3): string[] {
  const label = domainLabel(host);
  if (!label || label.length < 3) return [];
  const want = squash(label);
  const out = new Map<string, number>();
  for (const r of rows) {
    const q = r.query.toLowerCase().trim();
    if (!q || q.includes(".") || !squash(q).includes(want)) continue;
    const name = q.replace(BRAND_EXTRA, "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    out.set(name, (out.get(name) ?? 0) + r.clicks);
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([n]) => titleCase(n));
}

const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
};
const CA_PROVINCES = new Set(["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"]);
const AU_STATES = new Set(["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"]);

/**
 * Towns named in postal addresses in a text (a contact page, the site's footer), with the country the
 * address is in. Only full address forms count, so a sentence that merely mentions a place doesn't:
 * "Austin, TX 78751", "Toronto, ON M5V 2T6", "Surry Hills NSW 2010", "London SW1A 1AA".
 */
export function townsFromText(text: string): { town: string; country: string }[] {
  const out = new Map<string, string>();
  const town = "([A-Z][a-zA-Z.'’-]+(?: [A-Z][a-zA-Z.'’-]+){0,2})";
  for (const m of text.matchAll(new RegExp(`${town},? ([A-Z]{2}),? (\\d{5})(?:-\\d{4})?\\b`, "g"))) {
    if (US_STATES[m[2]]) out.set(m[1], "United States");
  }
  for (const m of text.matchAll(new RegExp(`${town},? ([A-Z]{2}),? ([A-Z]\\d[A-Z] ?\\d[A-Z]\\d)\\b`, "g"))) {
    if (CA_PROVINCES.has(m[2])) out.set(m[1], "Canada");
  }
  for (const m of text.matchAll(new RegExp(`${town},? (NSW|VIC|QLD|WA|SA|TAS|ACT|NT),? (\\d{4})\\b`, "g"))) {
    if (AU_STATES.has(m[2])) out.set(m[1], "Australia");
  }
  for (const m of text.matchAll(new RegExp(`${town},? ([A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2})\\b`, "g"))) {
    if (!out.has(m[1])) out.set(m[1], "United Kingdom");
  }
  // A street line ("4301 Guadalupe St") isn't a town: keep names that don't end in a street word.
  return [...out.entries()]
    .filter(([t]) => !/\b(st|street|rd|road|ave|avenue|blvd|suite|lane|ln|dr|drive|way|floor)\.?$/i.test(t))
    .map(([t, country]) => ({ town: t, country }));
}

/** The search to start with: the first brand, then the first town when it isn't in the brand already. */
export function startQuery(brands: readonly Hint[], towns: readonly Hint[], host: string | null): string {
  const brand = brands[0]?.text ?? (domainLabel(host) ? titleCase(domainLabel(host)!.replace(/[-_]+/g, " ")) : "");
  const town = towns[0]?.text ?? "";
  return town && !brand.toLowerCase().includes(town.toLowerCase()) ? `${brand} ${town}`.trim() : brand;
}

/* ───────────────────────────── local searches (Search Console) ───────────────────────────── */

export type LocalReason = "near" | "place" | "category" | "visit";
export const REASON_WORD: Record<LocalReason, string> = { near: "Near me", place: "Place", category: "Category", visit: "Visit" };

export interface LocalTerms {
  /** Town, region and postcode, as written in the business's address. */
  places: string[];
  /** Its Google categories, as people search them ("emergency dental" for "Emergency dental service"). */
  categories: string[];
}

/** "near me" and the other ways a search asks for somewhere close. */
const NEAR = /\b(near me|nearby|near by|close to me|closest|nearest|around me|in my area|open now|open today|open late|open (?:on )?(?:sundays?|saturdays?|weekends?)|24 ?hours?|24\/7)\b/;
/** Searches made to visit or contact a business: the way there, its hours ("… hours" at the end), its address. */
const VISIT = /\b(store locator|directions? to|directions|(?:opening|business|store|shop|office) (?:hours|times)|hours today|address|phone number|appointments?|booking|book an appointment|walk[- ]ins?)\b|\bhours\s*$/;
/** A category search that's a question, a job or a lesson isn't someone looking for a place. */
const NOT_A_VISIT = /^(how|what|why|when|is|are|can|does|do|should|will)\b|\b(diy|at home|yourself|meaning|definition|salary|salaries|jobs?|careers?|course|courses|school|degree|training)\b/;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A phrase as whole words, with an optional plural on its last word. */
const phrase = (p: string) => new RegExp(`(?:^|[^a-z0-9])${escape(p.toLowerCase())}(?:s|es)?(?=$|[^a-z0-9])`);

/** The business's own local words, from what Google shows about it. */
export function localTermsOf(b: { city: string | null; region: string | null; address: string | null; category: string | null; categories: readonly string[] }): LocalTerms {
  const places = new Set<string>();
  if (b.city?.trim()) places.add(b.city.trim());
  if (b.region?.trim() && b.region.trim().length > 2) places.add(b.region.trim());
  const address = b.address ?? "";
  // A US region written as its code ("TX") in the address: its full name.
  const us = /,\s*([A-Z]{2})\s+(\d{5})\b/.exec(address);
  if (us && US_STATES[us[1]]) places.add(US_STATES[us[1]]);
  const zip = /\b(\d{5})(?:-\d{4})?\s*$/.exec(address) ?? /\b([A-Z]\d[A-Z] ?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\s*$/.exec(address) ?? /\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+(\d{4})\s*$/.exec(address);
  if (zip) places.add(zip[1]);
  const categories = new Set<string>();
  for (const c of [b.category, ...b.categories]) {
    const clean = (c ?? "").toLowerCase().replace(/\b(services?|company|establishment)\b/g, "").replace(/\s+/g, " ").trim();
    if (clean.length > 2) categories.add(clean);
  }
  return { places: [...places], categories: [...categories] };
}

/**
 * Why a search is local for this business: it asks for somewhere near ("near"), names its town, region
 * or postcode ("place"), names one of its categories ("category"), or asks for its hours, address or the
 * way there ("visit"). A category alone in a question, a job or a lesson search doesn't count. [] when
 * it isn't local.
 */
export function localReasons(query: string, terms: LocalTerms): LocalReason[] {
  const q = ` ${query.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const out: LocalReason[] = [];
  if (NEAR.test(q)) out.push("near");
  if (terms.places.some((p) => phrase(p).test(q))) out.push("place");
  if (terms.categories.some((c) => phrase(c).test(q))) out.push("category");
  if (VISIT.test(q)) out.push("visit");
  if (out.length === 1 && out[0] === "category" && NOT_A_VISIT.test(q.trim())) return [];
  return out;
}

/** The place words a search names, as the business's address writes them ("Austin"). */
export function placesIn(query: string, terms: LocalTerms): string[] {
  const q = ` ${query.toLowerCase()} `;
  return terms.places.filter((p) => phrase(p).test(q));
}

/** One Search Console row of the app's 28-day dataset (lib/gsc/types QueryPageRow). */
export interface QueryPageInput {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}

interface QueryTotals {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}

/** One row per query: clicks and impressions added up, position weighted by impressions, the page with most clicks. */
export function byQuery(rows: readonly QueryPageInput[]): Map<string, QueryTotals> {
  const out = new Map<string, QueryTotals & { w: number; best: number }>();
  for (const r of rows) {
    if (!r.query) continue;
    const was = out.get(r.query);
    if (!was) {
      out.set(r.query, { query: r.query, page: r.page, clicks: r.clicks, impressions: r.impressions, position: r.position * r.impressions, w: r.impressions, best: r.clicks });
      continue;
    }
    was.clicks += r.clicks;
    was.impressions += r.impressions;
    was.position += r.position * r.impressions;
    was.w += r.impressions;
    if (r.clicks > was.best) {
      was.best = r.clicks;
      was.page = r.page;
    }
  }
  return new Map([...out].map(([k, v]) => [k, { query: v.query, page: v.page, clicks: v.clicks, impressions: v.impressions, position: v.w ? v.position / v.w : 0 }]));
}

export interface LocalQueryRow {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  /** The 28 days before; null when the search didn't show then. */
  before: { clicks: number; impressions: number; position: number } | null;
  reasons: LocalReason[];
  /** The place words it names. */
  places: string[];
  /** Already one of the business's keywords. */
  tracked: boolean;
}

/** The local searches among the site's, with their numbers now and in the 28 days before. Most clicks first. */
export function localQueries(current: readonly QueryPageInput[], previous: readonly QueryPageInput[], terms: LocalTerms, tracked: readonly string[]): LocalQueryRow[] {
  const now = byQuery(current), then = byQuery(previous);
  const have = new Set(tracked.map((k) => k.toLowerCase().trim()));
  const out: LocalQueryRow[] = [];
  for (const q of now.values()) {
    const reasons = localReasons(q.query, terms);
    if (!reasons.length) continue;
    const b = then.get(q.query);
    out.push({
      query: q.query,
      page: q.page,
      clicks: q.clicks,
      impressions: q.impressions,
      ctr: q.impressions ? q.clicks / q.impressions : 0,
      position: q.position,
      before: b ? { clicks: b.clicks, impressions: b.impressions, position: b.position } : null,
      reasons,
      places: placesIn(q.query, terms),
      tracked: have.has(q.query.toLowerCase().trim()),
    });
  }
  return out.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.query.localeCompare(b.query));
}

/* ───────────────────────────── visits from Google Maps (Analytics) ───────────────────────────── */

/**
 * THE RULE for "a visit from Google Maps or the business profile", on GA4's session source and medium:
 *
 *  1. The source is Google Maps itself: it contains "maps.google" (maps.google.com, maps.google.co.uk …)
 *     or "google.com/maps". These are clicks on the website link in Maps on a computer.
 *  2. Or the source or the medium is a business-profile tag: gbp, gmb, google_business_profile,
 *     googlebusinessprofile, google_my_business, googlemybusiness or business.google.com (any case, with
 *     "-" or "_" or a space). These come from a website link tagged with utm_source / utm_medium.
 *
 * Without a tag, Google sends most profile clicks as "google / organic" (and the Maps app as "(direct)"),
 * and those can't be told apart from other searches. So the card says to tag the profile's link:
 * ?utm_source=gbp&utm_medium=organic. GA4_MAPS_FILTER asks Analytics for a superset of these, and
 * isMapsVisit decides.
 */
const PROFILE_TAG = /^(gbp|gmb|google[ _-]?business[ _-]?profile|google[ _-]?my[ _-]?business|business\.google\.com)$/i;

export function isMapsVisit(source: string, medium: string): boolean {
  const s = (source ?? "").trim().toLowerCase(), m = (medium ?? "").trim().toLowerCase();
  if (s.includes("maps.google") || s.includes("google.com/maps")) return true;
  return PROFILE_TAG.test(s) || PROFILE_TAG.test(m);
}

/** What Analytics is asked for (a superset of isMapsVisit, which decides). */
export const GA4_MAPS_FILTER = {
  orGroup: {
    expressions: [
      { filter: { fieldName: "sessionSource", stringFilter: { matchType: "PARTIAL_REGEXP", value: "maps\\.google|google\\.com/maps|gbp|gmb|business", caseSensitive: false } } },
      { filter: { fieldName: "sessionMedium", stringFilter: { matchType: "PARTIAL_REGEXP", value: "gbp|gmb|business", caseSensitive: false } } },
    ],
  },
} as const;

export type ContactKind = "contact" | "booking" | "visit";
export const CONTACT_WORD: Record<ContactKind, string> = { contact: "Contact", booking: "Booking", visit: "Find us" };

const CONTACT_SEGMENTS: Record<ContactKind, string[]> = {
  booking: ["book", "booking", "bookings", "book-now", "book-online", "book-an-appointment", "appointment", "appointments", "schedule", "schedule-appointment", "reserve", "reservation", "reservations"],
  contact: ["contact", "contact-us", "contactus", "get-in-touch", "enquiry", "enquiries", "inquiry", "inquiries", "quote", "get-a-quote", "request-a-quote"],
  visit: ["location", "locations", "store", "stores", "store-locator", "find-a-store", "find-us", "directions", "visit", "visit-us", "our-office", "office", "offices"],
};

/**
 * A landing page that's for getting in touch, booking, or finding the business, by its path's segments
 * ("/contact-us", "/locations/austin", "/book-online.html"). A segment has to be one of those words, so
 * "/blog/booking-tips" isn't a booking page. null for any other page.
 */
export function contactKindOf(path: string): ContactKind | null {
  const segments = (path ?? "").toLowerCase().split(/[?#]/)[0].split("/").map((x) => x.replace(/\.(html?|php|aspx?)$/, "")).filter(Boolean);
  for (const kind of ["booking", "contact", "visit"] as const) if (segments.some((x) => CONTACT_SEGMENTS[kind].includes(x))) return kind;
  return null;
}

/** What Analytics is asked for (a superset of contactKindOf, which decides). */
export const GA4_CONTACT_FILTER = {
  filter: { fieldName: "landingPage", stringFilter: { matchType: "PARTIAL_REGEXP", value: "contact|enquir|inquir|quote|book|appointment|schedule|reserv|location|store|find-|directions|visit|office", caseSensitive: false } },
} as const;

/** "20261124" or "2026-11-24" → "2026-11-24". */
const isoDay = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d.slice(0, 10));
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export interface WeekRow {
  /** First and last day, inclusive (YYYY-MM-DD). */
  start: string;
  end: string;
  visits: number;
  keyEvents: number;
}

/** Full 7-day weeks ending on `end`, oldest first: never a part week at either end. Days outside them are left out. */
export function weeksOf(days: readonly { date: string; sessions: number; keyEvents: number }[], end: string, count = 12): WeekRow[] {
  const weeks: WeekRow[] = Array.from({ length: count }, (_, i) => {
    const last = addDays(end, -7 * (count - 1 - i));
    return { start: addDays(last, -6), end: last, visits: 0, keyEvents: 0 };
  });
  for (const d of days) {
    const day = isoDay(d.date);
    const w = weeks.find((x) => day >= x.start && day <= x.end);
    if (!w) continue;
    w.visits += d.sessions;
    w.keyEvents += d.keyEvents;
  }
  return weeks;
}

/* ───────────────────────────── the two halves, with their empty states ───────────────────────────── */

export type GscFailure = "not_connected" | "no_access" | "no_site" | "error";
export type GaFailure = "not_connected" | "no_scope" | "api_disabled" | "no_property" | "no_access" | "no_site" | "error";

export interface Window {
  start: string;
  end: string;
}

export type GscPart =
  | { ok: false; reason: GscFailure; message: string }
  | {
      ok: true;
      window: Window;
      previous: Window;
      rows: LocalQueryRow[];
      totals: { clicks: number; impressions: number; ctr: number; position: number; before: { clicks: number; impressions: number } };
      /** Every click the site got from Google in the window, for the local share. */
      siteClicks: number;
      terms: LocalTerms;
      generatedAt: string;
    };

export interface GaSourceRow {
  source: string;
  medium: string;
  visits: number;
  keyEvents: number;
}

export interface GaPageRow {
  page: string;
  kind: ContactKind;
  visits: number;
  before: number;
  keyEvents: number;
}

export type GaPart =
  | { ok: false; reason: GaFailure; message: string }
  | {
      ok: true;
      gaProperty: { id: string; displayName: string };
      weeks: WeekRow[];
      sources: GaSourceRow[];
      /** The last 4 weeks against the 4 before them. */
      recent: { visits: number; before: number; keyEvents: number };
      /** Maps visits as a share of every visit in the last 28 days (0–1), or null when Analytics had none. */
      share: number | null;
      /** Whether Analytics recorded any key event at all for these visits. */
      keyEventsSeen: boolean;
      pages: GaPageRow[];
      window: Window;
      generatedAt: string;
    };

export interface WebsiteData {
  business: { id: string; name: string; domain: string | null };
  property: string;
  host: string | null;
  /** How the business's own website relates to the property's site. */
  siteMatches: "same" | "related" | null;
  gsc: GscPart;
  ga: GaPart;
}

const GSC_MESSAGES: Record<GscFailure, string> = {
  not_connected: "Search Console isn't connected. Connect Google on the Properties page to see the local searches your site shows for.",
  no_access: "Your Google account no longer has this business's site in Search Console, so nothing was read.",
  no_site: "This business isn't filed under a website, so there's no Search Console data for it.",
  error: "Search Console couldn't be read just now. Try again in a moment.",
};

export const GA_MESSAGES: Record<GaFailure, string> = {
  not_connected: "Google isn't connected. Connect it on the Properties page to see visits from Google Maps.",
  no_scope: "Your Google sign-in doesn't include Analytics. Reconnect Google on the Properties page to allow it.",
  api_disabled: "The Google Analytics Data and Admin APIs aren't turned on in your Google Cloud project, so visits can't be read.",
  no_property: "No Google Analytics 4 property measures this site, so there are no visits to show.",
  no_access: "Your Google account no longer has this business's site, so nothing was read.",
  no_site: "This business isn't filed under a website, so there's no Analytics data for it.",
  error: "Analytics couldn't be read just now. Try again in a moment.",
};

export const gscFailure = (reason: GscFailure, message?: string): GscPart => ({ ok: false, reason, message: message || GSC_MESSAGES[reason] });
export const gaFailure = (reason: GaFailure, message?: string): GaPart => ({ ok: false, reason, message: message || GA_MESSAGES[reason] });

/** The Search Console half, from the app's 28-day dataset. */
export function gscPartOf(input: {
  business: { city: string | null; region: string | null; address: string | null; category: string | null; categories: readonly string[]; keywords: readonly string[] };
  current: readonly QueryPageInput[];
  previous: readonly QueryPageInput[];
  siteClicks: number | null;
  window: Window;
  previousWindow: Window;
  generatedAt: string;
}): GscPart {
  const terms = localTermsOf(input.business);
  const rows = localQueries(input.current, input.previous, terms, input.business.keywords);
  const clicks = rows.reduce((s, r) => s + r.clicks, 0), impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const position = impressions ? rows.reduce((s, r) => s + r.position * r.impressions, 0) / impressions : 0;
  const before = rows.reduce((s, r) => ({ clicks: s.clicks + (r.before?.clicks ?? 0), impressions: s.impressions + (r.before?.impressions ?? 0) }), { clicks: 0, impressions: 0 });
  return {
    ok: true,
    window: input.window,
    previous: input.previousWindow,
    rows,
    totals: { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position, before },
    siteClicks: input.siteClicks ?? input.current.reduce((s, r) => s + r.clicks, 0),
    terms,
    generatedAt: input.generatedAt,
  };
}

/** The Analytics half, from three reports: Maps visits by day, every visit in the last 28 days, and contact pages now and before. */
export function gaPartOf(input: {
  gaProperty: { id: string; displayName: string };
  /** Rows of dimensions [date, sessionSource, sessionMedium], metrics [sessions, keyEvents]. */
  maps: readonly { date: string; source: string; medium: string; sessions: number; keyEvents: number }[];
  /** Every session in the last 28 days of the window. */
  allVisits28: number;
  /** Rows of dimension [landingPage], metrics [sessions, keyEvents], for the last 28 days and the 28 before. */
  pagesNow: readonly { page: string; sessions: number; keyEvents: number }[];
  pagesBefore: readonly { page: string; sessions: number }[];
  end: string;
  generatedAt: string;
}): GaPart {
  const maps = input.maps.filter((r) => isMapsVisit(r.source, r.medium));
  const weeks = weeksOf(maps.map((r) => ({ date: r.date, sessions: r.sessions, keyEvents: r.keyEvents })), input.end);
  const bySource = new Map<string, GaSourceRow>();
  for (const r of maps) {
    if (!weeks.length || isoDay(r.date) < weeks[0].start || isoDay(r.date) > input.end) continue;
    const key = `${r.source}\u0000${r.medium}`;
    const row = bySource.get(key) ?? { source: r.source, medium: r.medium, visits: 0, keyEvents: 0 };
    row.visits += r.sessions;
    row.keyEvents += r.keyEvents;
    bySource.set(key, row);
  }
  const last4 = weeks.slice(-4), prev4 = weeks.slice(-8, -4);
  const sum = (ws: WeekRow[], k: "visits" | "keyEvents") => ws.reduce((s, w) => s + w[k], 0);
  const before = new Map<string, number>();
  for (const p of input.pagesBefore) if (contactKindOf(p.page)) before.set(p.page, (before.get(p.page) ?? 0) + p.sessions);
  const pages = new Map<string, GaPageRow>();
  for (const p of input.pagesNow) {
    const kind = contactKindOf(p.page);
    if (!kind) continue;
    const row = pages.get(p.page) ?? { page: p.page, kind, visits: 0, before: before.get(p.page) ?? 0, keyEvents: 0 };
    row.visits += p.sessions;
    row.keyEvents += p.keyEvents;
    pages.set(p.page, row);
  }
  for (const [page, n] of before) if (!pages.has(page)) pages.set(page, { page, kind: contactKindOf(page)!, visits: 0, before: n, keyEvents: 0 });
  return {
    ok: true,
    gaProperty: input.gaProperty,
    weeks,
    sources: [...bySource.values()].sort((a, b) => b.visits - a.visits),
    recent: { visits: sum(last4, "visits"), before: sum(prev4, "visits"), keyEvents: sum(last4, "keyEvents") },
    share: input.allVisits28 > 0 ? sum(last4, "visits") / input.allVisits28 : null,
    keyEventsSeen: weeks.some((w) => w.keyEvents > 0),
    pages: [...pages.values()].sort((a, b) => b.visits - a.visits || b.before - a.before),
    window: { start: weeks[0]?.start ?? input.end, end: input.end },
    generatedAt: input.generatedAt,
  };
}
