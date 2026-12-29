/**
 * The wall's filters and sort orders, and how they're kept in the page's address. Client-safe, pure.
 */

import { DAY } from "./stats";
import type { Review } from "./types";

export const SORTS = ["newest", "oldest", "highest", "lowest", "longest"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = { newest: "Newest", oldest: "Oldest", highest: "Highest rated", lowest: "Lowest rated", longest: "Longest" };

export const PERIODS = ["all", "30d", "90d", "12m"] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_LABEL: Record<Period, string> = { all: "Any time", "30d": "Last 30 days", "90d": "Last 90 days", "12m": "Last 12 months" };
const PERIOD_DAYS: Record<Exclude<Period, "all">, number> = { "30d": 30, "90d": 90, "12m": 365 };

export interface WallFilter {
  /** Star counts to show; empty shows every review. */
  stars: number[];
  answered: "any" | "yes" | "no";
  withText: boolean;
  localGuide: boolean;
  /** Only reviews with a reply drafted here. */
  drafted: boolean;
  period: Period;
  /** A topic's phrase. */
  topic: string | null;
  query: string;
  sort: Sort;
}

export const NO_FILTER: WallFilter = { stars: [], answered: "any", withText: false, localGuide: false, drafted: false, period: "all", topic: null, query: "", sort: "newest" };

const timeOf = (r: Review): number => {
  const t = r.at ? Date.parse(r.at) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

/** Case- and accent-blind text for searching. */
export const fold = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The reviews a filter shows, in its order. `topicIds` are the reviews that mention the chosen topic, `draftedIds`
 * the ones with a reply drafted here.
 */
export function applyFilter(reviews: readonly Review[], f: WallFilter, now: number, topicIds?: ReadonlySet<string> | null, draftedIds?: ReadonlySet<string> | null): Review[] {
  const q = fold(f.query.trim());
  const from = f.period === "all" ? -Infinity : now - PERIOD_DAYS[f.period] * DAY;
  const out = reviews.filter((r) => {
    if (f.stars.length && (r.rating === null || !f.stars.includes(Math.round(r.rating)))) return false;
    if (f.answered === "yes" && !r.reply) return false;
    if (f.answered === "no" && r.reply) return false;
    if (f.withText && !r.text) return false;
    if (f.localGuide && !r.localGuide) return false;
    if (f.drafted && !draftedIds?.has(r.id)) return false;
    if (from > -Infinity && timeOf(r) < from) return false;
    if (f.topic && topicIds && !topicIds.has(r.id)) return false;
    if (q && !fold(`${r.text ?? ""}\n${r.author ?? ""}\n${r.reply ?? ""}`).includes(q)) return false;
    return true;
  });
  const by: Record<Sort, (a: Review, b: Review) => number> = {
    newest: (a, b) => timeOf(b) - timeOf(a),
    oldest: (a, b) => timeOf(a) - timeOf(b),
    highest: (a, b) => (b.rating ?? 0) - (a.rating ?? 0) || timeOf(b) - timeOf(a),
    lowest: (a, b) => (a.rating ?? 6) - (b.rating ?? 6) || timeOf(b) - timeOf(a),
    longest: (a, b) => (b.text?.length ?? 0) - (a.text?.length ?? 0) || timeOf(b) - timeOf(a),
  };
  // Ties keep the order they came in (Array.prototype.sort is stable), so a refresh doesn't shuffle the wall.
  return out.sort((a, b) => by[f.sort](a, b) || a.id.localeCompare(b.id));
}

/** The filter as address parameters (only what differs from no filter). */
export function filterToParams(f: WallFilter, params: URLSearchParams): void {
  const set = (k: string, v: string | null) => (v ? params.set(k, v) : params.delete(k));
  set("stars", f.stars.length ? [...f.stars].sort((a, b) => b - a).join(",") : null);
  set("answered", f.answered === "any" ? null : f.answered);
  set("text", f.withText ? "1" : null);
  set("guide", f.localGuide ? "1" : null);
  set("draft", f.drafted ? "1" : null);
  set("period", f.period === "all" ? null : f.period);
  set("topic", f.topic);
  set("q", f.query || null);
  set("sort", f.sort === "newest" ? null : f.sort);
}

/** The filter an address asks for; anything it doesn't understand is left out. */
export function filterFromParams(params: URLSearchParams): WallFilter {
  const stars = (params.get("stars") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5);
  const answered = params.get("answered");
  const period = params.get("period") as Period | null;
  const sort = params.get("sort") as Sort | null;
  return {
    stars: [...new Set(stars)],
    answered: answered === "yes" || answered === "no" ? answered : "any",
    withText: params.get("text") === "1",
    localGuide: params.get("guide") === "1",
    drafted: params.get("draft") === "1",
    period: period && PERIODS.includes(period) ? period : "all",
    topic: params.get("topic")?.slice(0, 80) || null,
    query: (params.get("q") ?? "").slice(0, 120),
    sort: sort && SORTS.includes(sort) ? sort : "newest",
  };
}
