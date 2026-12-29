/**
 * Where the user's own sites rank. It's read from the made-up Search Console (../../search.ts), so a keyword has
 * the same position, page and clicks in every part of the app. Pages Google hasn't indexed never rank here.
 */
import { searchAnalytics } from "../../search";
import { existed, findPage } from "../../site";
import { PROPERTIES, WINDOW_END_BACK, day, iso } from "../../world";
import { ago } from "./drift";

export interface OwnRank {
  query: string;
  position: number;
  /** The position in the 28 days before, or null when it's new. */
  before: number | null;
  clicks: number;
  impressions: number;
  /** The site's page with the most clicks for it. */
  url: string;
  pages: { url: string; position: number; clicks: number }[];
}

const spot = (position: number): number => Math.max(1, Math.min(100, Math.round(position)));
const kept = new Map<string, Map<string, OwnRank>>();

/** Every named query for one of the user's sites: example.com, shop.example.com or blog.example.com. */
export function ownRanks(host = "example.com"): Map<string, OwnRank> {
  const key = `${host}|${iso(day(0))}`, known = kept.get(key), property = PROPERTIES.find((p) => p.host === host);
  if (known) return known;
  const out = new Map<string, OwnRank>();
  if (property) {
    const rows = (from: number, to: number, dimensions: string[]) => searchAnalytics(property.siteUrl, { startDate: iso(day(from)), endDate: iso(day(to)), dimensions, rowLimit: 25000 }).rows ?? [];
    const end = WINDOW_END_BACK, was = new Map(rows(end + 55, end + 28, ["query"]).map((r) => [r.keys![0], spot(r.position)]));
    for (const r of rows(end + 27, end, ["query"])) out.set(r.keys![0], { query: r.keys![0], position: spot(r.position), before: was.get(r.keys![0]) ?? null, clicks: r.clicks, impressions: r.impressions, url: "", pages: [] });
    for (const r of rows(end + 27, end, ["query", "page"])) out.get(r.keys![0])?.pages.push({ url: r.keys![1], position: spot(r.position), clicks: r.clicks });
    for (const x of out.values()) { x.pages.sort((a, b) => b.clicks - a.clicks || a.position - b.position); x.url = x.pages[0]?.url ?? `https://${host}/`; }
  }
  if (kept.size > 6) kept.clear();
  kept.set(key, out);
  return out;
}

/**
 * Every query example.com has ever ranked for. It's the same whichever day a request is about, so results saved
 * for a day are never mixed with another day's.
 */
export function everRanked(query: string): boolean {
  const now = new Date(), date = iso(day(0, now));
  if (ever.date !== date) {
    const rows = searchAnalytics(PROPERTIES[0].siteUrl, { startDate: iso(day(480, now)), endDate: iso(day(WINDOW_END_BACK, now)), dimensions: ["query"], rowLimit: 25000 }, now).rows ?? [];
    ever = { date, queries: new Set(rows.map((r) => r.keys![0])) };
  }
  return ever.queries.has(query);
}
let ever = { date: "", queries: new Set<string>() };

/** Whether Google had a page on the day this request is about, so it could rank and be cited. */
export const inGoogle = (host: string, path: string): boolean => { const p = findPage(host, path); return !!p && ["live", "extra"].includes(p.reason) && existed(p, ago()); };
export const pageTitle = (host: string, path: string): string | undefined => findPage(host, path)?.title;
