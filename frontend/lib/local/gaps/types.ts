/**
 * Keyword gaps for a local business: what a gap check saves, and the rows the page draws. Client-safe.
 *
 * A check buys, from DataForSEO Labs (country-level): for each competitor, the keywords its site ranks
 * for and yours doesn't (domain_intersection, intersections false), and the keywords where your site
 * ranks 11th or lower (ranked_keywords). Everything after that is free and done here or on the page.
 */

import type { CompetitorOption } from "./known";

/** One keyword as Labs reported it for one site. */
export interface GapRow {
  keyword: string;
  volume: number;
  /** Keyword difficulty 0–100, null when Labs has none. */
  kd: number | null;
  /** Labs' main search intent ("commercial", "informational" …), "" when unknown. */
  intent: string;
  cpc: number | null;
  /** That site's organic position (1–100), null when it isn't in the top 100. */
  position: number | null;
  url: string;
}

/** One paid call of a check and what it brought back. */
export interface GapPart {
  status: "running" | "done" | "failed";
  rows: GapRow[];
  /** What DataForSEO reported charging, USD. */
  cost: number | null;
  /** Labs' total for the query (more than `rows` when the list was cut at the limit). */
  total?: number | null;
  error?: string;
}

/** A gap run's data (local_runs.data, kind "gaps"). */
export interface GapRunData {
  /** Your website, as compared. */
  you: string;
  /** Labs' location (a country) and language. */
  locationName: string;
  languageCode: string;
  competitors: Pick<CompetitorOption, "domain" | "name" | "cid" | "from">[];
  /** By competitor domain: the keywords it ranks for and you don't. */
  parts: Record<string, GapPart>;
  /** Where you rank 11–100. */
  own: GapPart | null;
}

/** How many keywords each call asks Labs for: the price card quotes this many items. */
export const GAP_LIMIT = 300;
export const OWN_LIMIT = 500;
/** The most competitors one check compares. */
export const GAP_MAX_COMPETITORS = 5;

/** A row of the opportunity table. */
export interface Opportunity {
  keyword: string;
  volume: number;
  kd: number | null;
  intent: string;
  cpc: number | null;
  /** Each compared competitor's position: a number, null = not in its list (not in the top 100), undefined = that part failed. */
  positions: Record<string, number | null | undefined>;
  /** Your position (11–100), or null when your site isn't in the top 100. */
  you: number | null;
  /** "missing": they rank, you don't. "behind": you rank past page 1. */
  kind: "missing" | "behind";
  /** Compared competitors ranking for it (at least 1, see FORMULA). */
  ranking: number;
  /** How far you are from page 1, 0.1–1 (see FORMULA). */
  distance: number;
  score: number;
  /** Why it looks local, or null when it doesn't. */
  local: LocalReason | null;
  /** Also scanned on the map, where you're outside the top 3 at most points. */
  mapGap: boolean;
}

export type LocalReason = "city" | "near me" | "category" | "service";

/** The score, as the page explains it. Keep this and `scoreOf` saying the same thing. */
export const FORMULA = {
  short: "Score = searches a month × (1 − difficulty ÷ 100) × competitors ranking × distance from page 1",
  parts: [
    "Searches a month: Google's monthly searches for the keyword in this country (DataForSEO Labs).",
    "Difficulty: Labs' keyword difficulty, 0–100. Unknown counts as 50.",
    "Competitors ranking: how many of the compared sites rank for it in the top 100. Keywords where you're already past page 1 count 1, because this check doesn't ask where they rank.",
    "Distance from page 1: pages away ÷ 10. Positions 11–20 are 0.1, 21–30 are 0.2 … 91–100 are 0.9, and not in the top 100 is 1.",
  ],
} as const;

/** Pages away from page 1, ÷ 10: 11–20 → 0.1 … 91–100 → 0.9, not in the top 100 → 1. Page 1 → 0. */
export function distanceOf(position: number | null): number {
  if (position === null) return 1;
  if (position <= 10) return 0;
  return Math.min(10, Math.ceil(position / 10) - 1) / 10;
}

export function scoreOf(input: { volume: number; kd: number | null; ranking: number; you: number | null }): number {
  const kd = input.kd === null ? 50 : Math.min(100, Math.max(0, input.kd));
  return Math.round(Math.max(0, input.volume) * (1 - kd / 100) * Math.max(1, input.ranking) * distanceOf(input.you));
}

/* ───────────────────────────── local intent ───────────────────────────── */

export interface LocalTerms {
  /** The town, as whole words ("austin", "new york"). */
  city: string[];
  /** Word stems of the business's categories, with their usual other forms (dentist → dental). */
  category: string[];
  /** Word stems of the keywords the user follows, other than the town and the category. */
  service: string[];
}

const STOP = new Set([
  "a", "an", "and", "the", "of", "in", "for", "to", "on", "at", "by", "with", "my", "me", "near", "best", "top", "good", "cheap",
  "affordable", "local", "service", "services", "company", "business", "agency", "store", "shop", "center", "centre", "office", "open", "now",
]);

/** A word's stem: plural endings off ("clinics" → "clinic", "batteries" → "battery"). */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

const wordsOf = (text: string): string[] => text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A trade's usual other forms: dentist → dental, dentistry; plumber → plumbing; electrician → electrical. */
function forms(word: string): string[] {
  const out = [word];
  if (word.length > 5 && word.endsWith("ist")) {
    const root = word.slice(0, -3);
    out.push(`${root}al`, `${root}istry`, `${root}ic`);
  }
  if (word.length > 5 && word.endsWith("ian")) {
    const root = word.slice(0, -3);
    out.push(root, `${root}al`);
  }
  if (word.length > 5 && word.endsWith("er")) out.push(`${word.slice(0, -2)}ing`);
  return out;
}

export function localTerms(b: { city: string | null; category: string | null; categories: string[]; keywords: string[] }): LocalTerms {
  const city = b.city ? [wordsOf(b.city).join(" ")].filter(Boolean) : [];
  const cityWords = new Set(city.flatMap(wordsOf));
  const category = [...new Set([b.category ?? "", ...b.categories].flatMap(wordsOf).filter((w) => !STOP.has(w) && !cityWords.has(w)).flatMap(forms).map(stem))];
  const cat = new Set(category);
  const service = [...new Set(b.keywords.flatMap(wordsOf).filter((w) => w.length > 2 && !STOP.has(w) && !cityWords.has(w)).map(stem).filter((w) => !cat.has(w)))];
  return { city, category, service };
}

const NEAR = /\b(near me|nearby|near by|close to me|closest|open now|in my area|24 ?hours?|24\/7)\b/i;

/** Why a keyword looks local: the town, "near me" and the like, the category, or a service the user follows. */
export function localReason(keyword: string, terms: LocalTerms): LocalReason | null {
  const words = wordsOf(keyword);
  const joined = ` ${words.join(" ")} `;
  if (terms.city.some((c) => c && joined.includes(` ${c} `))) return "city";
  if (NEAR.test(keyword)) return "near me";
  const stems = words.map(stem);
  if (stems.some((w) => terms.category.includes(w))) return "category";
  if (stems.some((w) => terms.service.includes(w))) return "service";
  return null;
}

export const LOCAL_WORD: Record<LocalReason, string> = { city: "Names the town", "near me": "Near me", category: "Your category", service: "A service you follow" };

/* ───────────────────────────── the table ───────────────────────────── */

const fold = (k: string): string => k.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();

/**
 * The opportunity rows of a check: every keyword a compared site ranks for and yours doesn't, plus
 * the ones where you're past page 1, scored (FORMULA), best first. `localOnly` keeps the ones that
 * look local (localReason).
 */
export function opportunities(
  data: GapRunData,
  business: { city: string | null; category: string | null; categories: string[]; keywords: string[] },
  opts: { localOnly?: boolean; mapGaps?: string[] } = {},
): { rows: Opportunity[]; all: number; local: number } {
  const terms = localTerms(business);
  const mapGaps = new Set((opts.mapGaps ?? []).map(fold));
  const domains = data.competitors.map((c) => c.domain);
  const byKey = new Map<string, Opportunity>();
  const row = (r: GapRow): Opportunity => {
    const key = fold(r.keyword);
    let o = byKey.get(key);
    if (!o) {
      o = { keyword: r.keyword, volume: r.volume, kd: r.kd, intent: r.intent, cpc: r.cpc, positions: {}, you: null, kind: "missing", ranking: 0, distance: 1, score: 0, local: null, mapGap: false };
      byKey.set(key, o);
    }
    if (r.volume > o.volume) o.volume = r.volume;
    if (o.kd === null && r.kd !== null) o.kd = r.kd;
    if (!o.intent && r.intent) o.intent = r.intent;
    if (o.cpc === null && r.cpc !== null) o.cpc = r.cpc;
    return o;
  };
  for (const domain of domains) {
    const part = data.parts[domain];
    if (part?.status !== "done") continue;
    for (const r of part.rows) {
      if (!r.keyword) continue;
      row(r).positions[domain] = r.position;
    }
  }
  if (data.own?.status === "done") {
    for (const r of data.own.rows) {
      if (!r.keyword || r.position === null || r.position <= 10) continue;
      const o = row(r);
      o.you = o.you === null ? r.position : Math.min(o.you, r.position);
    }
  }
  const rows: Opportunity[] = [];
  for (const [key, o] of byKey) {
    for (const d of domains) {
      // A competitor whose part came back but doesn't list the keyword: not in its top 100.
      if (!(d in o.positions) && data.parts[d]?.status === "done") o.positions[d] = null;
    }
    o.kind = o.you === null ? "missing" : "behind";
    o.ranking = Math.max(1, domains.filter((d) => typeof o.positions[d] === "number").length);
    o.distance = distanceOf(o.you);
    o.score = scoreOf(o);
    o.local = localReason(o.keyword, terms);
    o.mapGap = mapGaps.has(key);
    rows.push(o);
  }
  rows.sort((a, b) => b.score - a.score || b.volume - a.volume || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0));
  const local = rows.filter((r) => r.local !== null);
  return { rows: opts.localOnly ? local : rows, all: rows.length, local: local.length };
}

/** The run's summary for the Overview: `{ gaps, competitors, keywords }` (gaps counts the local ones, the page's first view). */
export function gapSummary(data: GapRunData, business: Parameters<typeof opportunities>[1]): { gaps: number; competitors: number; keywords: number } {
  const { all, local } = opportunities(data, business);
  const competitors = data.competitors.filter((c) => data.parts[c.domain]?.status === "done").length;
  return { gaps: local, competitors, keywords: all };
}
