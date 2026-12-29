/**
 * The maths behind the dashboard's AI Insights: which keywords lost or gained the most
 * clicks and why, which keywords and pages are new in Google, which new pages on the site Google
 * does not index, and how much URL Inspection one dashboard open may spend.
 *
 * Everything compares the last 28 days with the 28 before, from the Search Console dataset the
 * app already caches (lib/gsc/service buildDataset). Pure: no I/O, no clock reads except where a
 * caller passes `now` — so every rule here is pinned by fixtures in ./__tests__.
 *
 * Ranking is by clicks lost or gained, never by percentage: on real data a % sort put 3 → 0
 * above 79 → 6, and 36 of 82 risers tied at +100% (pctChange(0, n) = 100).
 */

import { statusFromInspection } from "@/lib/gsc/indexation";
import type { IndexationPage, QueryPageRow, SearchAnalyticsRow } from "@/lib/gsc/types";
import type { MoveCause } from "./types";

/** Each window is 28 days; the sparklines cover both (56). */
export const WINDOW_DAYS = 28;
export const SERIES_DAYS = 56;
/** A mover needs at least this many clicks in one of the two windows (the search-trends rule). */
export const MIN_MOVER_CLICKS = 3;
/** A new keyword or page needs this many impressions in the current window to be worth a ticker. */
export const MIN_NEW_IMPRESSIONS = 10;
/** searchAnalytics.query's row cap; a window that returned this many rows was cut off. */
export const ROW_CAP = 25_000;
/** "New" for a page on the site: sitemap <lastmod> or our own first sighting within this many days. */
export const NEW_PAGE_DAYS = 14;
/** Items kept per card (the featured one first). */
export const TOP_ITEMS = 3;
/** URL Inspection the dashboard may spend without the user asking: per open, and per day. */
export const INSPECT_PER_OPEN = 10;
export const INSPECT_PER_DAY = 50;

const DAY_MS = 86_400_000;

/* ───────────────────────────── dates ───────────────────────────── */

export const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number): string => ymd(dayMs(day) + n * DAY_MS);

/**
 * The last day of data a dataset built now would hold. buildDataset ends its windows 3 days back
 * (final data only), so this is what "Search Console has a newer day" is measured against.
 */
export function expectedDataThrough(now: number = Date.now()): string {
  return ymd(now - 3 * DAY_MS);
}

/**
 * The last day a stored dataset covers. The dataset does not record its windows; buildDataset
 * derives them from the clock right before generatedAt is stamped, so the same arithmetic on
 * generatedAt gives them back (a sync that straddles midnight UTC is a day off, and harmless).
 */
export function datasetThrough(generatedAt: string): string {
  const t = Date.parse(generatedAt);
  return expectedDataThrough(Number.isFinite(t) ? t : Date.now());
}

export interface InsightWindows {
  prevStart: string;
  prevEnd: string;
  curStart: string;
  curEnd: string;
}

/** The two 28-day windows ending on `curEnd`, exactly as buildDataset lays them out. */
export function windowsEndingOn(curEnd: string): InsightWindows {
  const curStart = addDays(curEnd, -(WINDOW_DAYS - 1));
  const prevEnd = addDays(curStart, -1);
  const prevStart = addDays(prevEnd, -(WINDOW_DAYS - 1));
  return { prevStart, prevEnd, curStart, curEnd };
}

/* ───────────────────────────── aggregation ───────────────────────────── */

export interface Agg {
  key: string;
  clicks: number;
  impressions: number;
  /** Impression-weighted average; null when there were no impressions to average. */
  position: number | null;
  /** For queries: the page earning the most clicks (first one wins a tie). For pages: itself. */
  page: string;
  /**
   * Impressions of its largest single row (query×page, or the one ['page'] row). A truncated
   * window drops rows, not keys, so "was it cut off?" is a question about rows (pickNew).
   */
  rowMax?: number;
}

/** Query×page rows folded per query or per page, in one pass. */
export function aggregate(rows: QueryPageRow[], by: "query" | "page"): Map<string, Agg> {
  const out = new Map<string, Agg & { _w: number; _best: number; rowMax: number }>();
  for (const row of rows) {
    const key = by === "query" ? row.query : row.page;
    if (!key) continue;
    const agg = out.get(key);
    if (!agg) {
      out.set(key, {
        key,
        clicks: row.clicks,
        impressions: row.impressions,
        position: row.position * row.impressions,
        page: row.page,
        rowMax: row.impressions,
        _w: row.impressions,
        _best: row.clicks,
      });
      continue;
    }
    agg.clicks += row.clicks;
    agg.impressions += row.impressions;
    agg.position = (agg.position ?? 0) + row.position * row.impressions;
    agg._w += row.impressions;
    if (row.impressions > agg.rowMax) agg.rowMax = row.impressions;
    if (by === "query" && row.clicks > agg._best) {
      agg._best = row.clicks;
      agg.page = row.page;
    }
  }
  const result = new Map<string, Agg>();
  for (const [key, a] of out) {
    result.set(key, {
      key,
      clicks: a.clicks,
      impressions: a.impressions,
      position: a._w > 0 ? (a.position ?? 0) / a._w : null,
      page: a.page,
      rowMax: a.rowMax,
    });
  }
  return result;
}

/** Rows of a ['page'] call (keys[0] = the page): one Agg per page, anonymized queries included. */
export function aggregatePageRows(rows: SearchAnalyticsRow[]): Map<string, Agg> {
  const out = new Map<string, Agg>();
  for (const row of rows) {
    const page = row.keys?.[0] ?? "";
    if (!page) continue;
    const impressions = row.impressions ?? 0;
    const prev = out.get(page);
    if (prev) {
      // Google returns one row per page; merge defensively all the same.
      const w = (prev.impressions || 0) + impressions;
      prev.position = w > 0 ? ((prev.position ?? 0) * prev.impressions + (row.position ?? 0) * impressions) / w : null;
      prev.clicks += row.clicks ?? 0;
      prev.impressions = w;
      prev.rowMax = Math.max(prev.rowMax ?? 0, impressions);
      continue;
    }
    out.set(page, {
      key: page,
      clicks: row.clicks ?? 0,
      impressions,
      position: impressions > 0 ? (row.position ?? 0) : null,
      page,
      rowMax: impressions,
    });
  }
  return out;
}

/* ───────────────────────────── movers ───────────────────────────── */

export interface Side {
  clicks: number;
  impressions: number;
  position: number | null;
  ctr: number;
}

export interface Mover {
  query: string;
  /** The page the query is attributed to: the current window's top page, else the previous one's. */
  page: string;
  prev: Side;
  cur: Side;
  /** cur.clicks − prev.clicks. */
  delta: number;
  cause: MoveCause;
}

const side = (agg: Agg | undefined): Side => ({
  clicks: agg?.clicks ?? 0,
  impressions: agg?.impressions ?? 0,
  position: agg && agg.impressions > 0 ? agg.position : null,
  ctr: agg && agg.impressions > 0 ? agg.clicks / agg.impressions : 0,
});

/** Impressions moving this much (either way) at a steady position is demand, not ranking. */
const DEMAND_SHIFT = 0.3;
/** A position change of more than one place is a ranking move. */
const RANK_SHIFT = 1;
/** CTR moving this much (relative) at a steady position and demand is the result being clicked more or less. */
const CTR_SHIFT = 0.15;

/**
 * Why a keyword's clicks moved, from the numbers alone:
 *   ranking  the average position moved more than one place the same way as the clicks
 *   demand   position steady, impressions moved 30%+ the same way (seasonality, interest)
 *   ctr      position and impressions steady, CTR moved 15%+ (a SERP feature, the snippet)
 *   mixed    anything else, including a side with no impressions at all (no position to compare)
 * A ranking loss usually costs impressions too, so ranking is decided first.
 */
export function moveCause(prev: Side, cur: Side): MoveCause {
  if (prev.position === null || cur.position === null || prev.impressions <= 0) return "mixed";
  const down = cur.clicks < prev.clicks;
  const gained = prev.position - cur.position; // positive = moved up the results
  const impChange = (cur.impressions - prev.impressions) / prev.impressions;
  const ctrChange = prev.ctr > 0 ? (cur.ctr - prev.ctr) / prev.ctr : cur.ctr > 0 ? Infinity : 0;
  if (down ? gained < -RANK_SHIFT : gained > RANK_SHIFT) return "ranking";
  if (Math.abs(gained) > RANK_SHIFT) return "mixed";
  if (down ? impChange <= -DEMAND_SHIFT : impChange >= DEMAND_SHIFT) return "demand";
  if (down ? ctrChange <= -CTR_SHIFT : ctrChange >= CTR_SHIFT) return "ctr";
  return "mixed";
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Keywords with at least 3 clicks in either window, split into declining and increasing, ranked
 * by clicks lost or gained. Ties go to the bigger base (previous clicks for a decline, current
 * for a rise), then impressions, then the query text, so the featured item never flickers.
 */
export function pickMovers(current: QueryPageRow[], previous: QueryPageRow[]): { declining: Mover[]; increasing: Mover[] } {
  const cur = aggregate(current, "query");
  const prev = aggregate(previous, "query");
  const declining: Mover[] = [];
  const increasing: Mover[] = [];
  for (const query of new Set([...cur.keys(), ...prev.keys()])) {
    const c = cur.get(query);
    const p = prev.get(query);
    const curSide = side(c);
    const prevSide = side(p);
    if (curSide.clicks < MIN_MOVER_CLICKS && prevSide.clicks < MIN_MOVER_CLICKS) continue;
    const delta = curSide.clicks - prevSide.clicks;
    if (delta === 0) continue;
    const mover: Mover = {
      query,
      page: c?.page || p?.page || "",
      prev: prevSide,
      cur: curSide,
      delta,
      cause: moveCause(prevSide, curSide),
    };
    (delta < 0 ? declining : increasing).push(mover);
  }
  declining.sort(
    (a, b) =>
      a.delta - b.delta ||
      b.prev.clicks - a.prev.clicks ||
      b.prev.impressions - a.prev.impressions ||
      byText(a.query, b.query),
  );
  increasing.sort(
    (a, b) =>
      b.delta - a.delta ||
      b.cur.clicks - a.cur.clicks ||
      b.cur.impressions - a.cur.impressions ||
      byText(a.query, b.query),
  );
  return { declining, increasing };
}

/* ───────────────────────────── new keywords and pages ───────────────────────────── */

/** Whether the previous window was cut off at the row cap, and the smallest row it still returned. */
export interface WindowCoverage {
  truncated: boolean;
  /** Impressions of the smallest row returned (fewest clicks, then fewest impressions). */
  floor: number;
}

export function coverageOf(rows: { clicks?: number; impressions?: number }[], cap: number = ROW_CAP): WindowCoverage {
  if (rows.length < cap) return { truncated: false, floor: 0 };
  let minClicks = Infinity;
  let floor = Infinity;
  for (const r of rows) {
    const clicks = r.clicks ?? 0;
    const impressions = r.impressions ?? 0;
    if (clicks < minClicks || (clicks === minClicks && impressions < floor)) {
      minClicks = clicks;
      floor = impressions;
    }
  }
  return { truncated: true, floor: Number.isFinite(floor) ? floor : 0 };
}

export interface NewPick {
  items: Agg[];
  /** Absent from a truncated previous window and not above its smallest row: maybe just cut off. */
  untrusted: number;
  /** Seen by us before the previous window started: back again, not new. */
  returning: number;
}

/**
 * Keys present now and absent from the previous window, with at least 10 impressions, ranked by
 * impressions. "Absent" is only trusted when the previous window was not cut off at 25k rows, or
 * when the key's largest single row beats the smallest row that window still returned — anything
 * below that line may simply have been in the cut-off tail. The floor is per row, so the test is
 * too: a keyword spread over ten pages at 10 impressions each sums to 100, yet every one of its
 * rows sat under a floor of 11 and could all have been cut. `seenBefore` (our first-seen history)
 * drops keys that were around before the comparison started.
 */
export function pickNew(
  cur: Map<string, Agg>,
  prev: Map<string, Agg>,
  prevCoverage: WindowCoverage,
  opts: { minImpressions?: number; seenBefore?: (key: string) => boolean } = {},
): NewPick {
  const min = opts.minImpressions ?? MIN_NEW_IMPRESSIONS;
  const items: Agg[] = [];
  let untrusted = 0;
  let returning = 0;
  for (const [key, agg] of cur) {
    if (prev.has(key) || agg.impressions < min) continue;
    if (prevCoverage.truncated && !((agg.rowMax ?? agg.impressions) > prevCoverage.floor)) {
      untrusted++;
      continue;
    }
    if (opts.seenBefore?.(key)) {
      returning++;
      continue;
    }
    items.push(agg);
  }
  items.sort(
    (a, b) =>
      b.impressions - a.impressions ||
      b.clicks - a.clicks ||
      (a.position ?? Infinity) - (b.position ?? Infinity) ||
      byText(a.key, b.key),
  );
  return { items, untrusted, returning };
}

/* ───────────────────────────── first seen ───────────────────────────── */

export interface SeenUpsert {
  key: string;
  firstSeen: string;
  lastSeen: string;
  source: string;
}

export interface SeenRow {
  firstSeen: string;
  source: string;
}

/** A first-seen date we may show: one written from a real sighting, not from the first pass's "on or before". */
export const isBaselineSource = (source: string): boolean => source.endsWith("-baseline");

/**
 * gsc_seen rows for one dataset pass. The first pass for a property (`baseline`) cannot tell new
 * from old, so it records "on or before" dates and marks them -baseline: keys in the previous
 * window on its start, keys only in the current window on the current start. Later passes date a
 * key that just appeared to the first day the last pass had not covered yet. Stored with LEAST/
 * GREATEST, so a pass never moves a first sighting later.
 */
export function seenRowsFor(
  curKeys: Iterable<string>,
  prevKeys: Iterable<string>,
  w: InsightWindows,
  opts: { baseline: boolean; lastThrough: string | null; source?: string },
): SeenUpsert[] {
  const base = opts.source ?? "gsc";
  const source = opts.baseline ? `${base}-baseline` : base;
  const out = new Map<string, SeenUpsert>();
  for (const key of prevKeys) {
    if (key) out.set(key, { key, firstSeen: w.prevStart, lastSeen: w.prevEnd, source });
  }
  let firstNew = w.curStart;
  if (!opts.baseline && opts.lastThrough) {
    const next = addDays(opts.lastThrough, 1);
    if (next > firstNew) firstNew = next > w.curEnd ? w.curEnd : next;
  }
  for (const key of curKeys) {
    if (!key) continue;
    const known = out.get(key);
    if (known) known.lastSeen = w.curEnd;
    else out.set(key, { key, firstSeen: opts.baseline ? w.curStart : firstNew, lastSeen: w.curEnd, source });
  }
  return [...out.values()];
}

/** A query with fewer impressions than this in both windows is not recorded in gsc_seen (see seenKeys). */
export const SEEN_MIN_IMPRESSIONS = 3;

/**
 * The query keys a pass records in gsc_seen, per window: those with at least `min` impressions in
 * either window. Most of a long tail is one or two searches gone the next month — 93% of the keys
 * on a property shaped like harborlane.example's, 86% on a 25,000-row one — and none of it can be a
 * "new keyword" (that takes MIN_NEW_IMPRESSIONS). Recorded, it grew the table by every one-off
 * search for 16 months: hundreds of thousands of rows on a big property. The price: a keyword
 * that only ever had one or two impressions before reads as new when it comes back.
 */
export function seenKeys(cur: Map<string, Agg>, prev: Map<string, Agg>, min: number = SEEN_MIN_IMPRESSIONS): { cur: string[]; prev: string[] } {
  const keep = (key: string) => (cur.get(key)?.impressions ?? 0) >= min || (prev.get(key)?.impressions ?? 0) >= min;
  return { cur: [...cur.keys()].filter(keep), prev: [...prev.keys()].filter(keep) };
}

/** At least this many first sightings in one pass of the site's page list… */
export const SIGHTING_BURST_MIN = 25;
/** …that are also at least this share of the list make a burst (see isSightingBurst). */
export const SIGHTING_BURST_SHARE = 0.1;

/**
 * Whether a pass that saw `unseen` of a `total`-URL page list for the first time should record
 * those sightings as a baseline rather than as "new today". That many arrive together when the
 * list was read more fully than before — a child sitemap that failed or timed out on an earlier
 * pass, the 5,000-URL cap landing elsewhere, a deeper audit — far more often than when a site
 * publishes that much in a day. Taken as new, every old page without impressions would turn up
 * as a "new page not indexed" and take the day's inspections; as a baseline they cannot, and a
 * page that really is new still shows through its <lastmod> (when the list's dates can be
 * trusted: lastmodTrust).
 */
export function isSightingBurst(unseen: number, total: number): boolean {
  return unseen >= SIGHTING_BURST_MIN && unseen >= total * SIGHTING_BURST_SHARE;
}

/** The first day a daily series has impressions, as a date (series[0] is `start`). */
export function firstDayWithImpressions(impressions: number[], start: string): string | null {
  const i = impressions.findIndex((v) => v > 0);
  return i < 0 ? null : addDays(start, i);
}

/* ───────────────────────────── new pages not indexed ───────────────────────────── */

/** Percent-escapes in upper case: /caf%c3%a9 and /café (which URL() writes as /caf%C3%A9) are one page. */
const upperEscapes = (s: string): string => s.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());

/**
 * A URL as matching sees it: host without www and in lower case, no scheme, no fragment, no
 * trailing slash, percent-escapes in upper case. Only for comparing a sitemap's URL with Search
 * Console's — a sitemap that says http://www. while Google reports https://, or writes its escapes
 * in lower case, must not make a page with traffic look like one with none (and cost an inspection).
 */
export function urlMatchKey(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
    return `${host}${upperEscapes(path)}${upperEscapes(u.search)}`;
  } catch {
    return raw.trim().toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "");
  }
}

export interface UniverseUrl {
  url: string;
  /** The site's own <lastmod>, epoch ms. */
  lastmod: number | null;
  /** Our first sighting of the URL (YYYY-MM-DD) and whether it is a real one (not the first pass). */
  firstSeen: string | null;
  trusted: boolean;
}

export type NotIndexedStatus = "not_indexed" | "indexed" | "pending";

/**
 * What made a page count as new: our own sighting of it appearing in the page list ("seen" — new
 * to the list), or only the site's own <lastmod> ("lastmod" — new, or an old page edited lately;
 * a <lastmod> cannot tell the two apart, so the card says "new or updated" for these).
 */
export type NewBasis = "seen" | "lastmod";

export interface NotIndexedEntry {
  url: string;
  /** When it became new: the later of a recent <lastmod> and a recent real first sighting (ms). */
  at: number;
  status: NotIndexedStatus;
  /** Absent on rows written before it existed: read as "seen", the wording those rows had. */
  basis?: NewBasis;
  coverageState?: string;
  inspectedAt?: string;
}

/** A page list whose <lastmod> dates fall in the last 14 days this often (count and share)… */
export const LASTMOD_RECENT_MIN = 25;
export const LASTMOD_RECENT_SHARE = 0.25;
/** …with at least this share of them inside one day, is stamping dates, not reporting edits. */
export const LASTMOD_BURST_SHARE = 0.5;
/** So is one where this many (count and share) carry one stamp made as it was served or built. */
export const LASTMOD_STAMP_MIN = 5;
export const LASTMOD_STAMP_SHARE = 0.5;
/** A <lastmod> this close to the fetch (or later) was written as the sitemap was served. */
const STAMP_WINDOW_MS = 15 * 60_000;

export interface LastmodTrust {
  trusted: boolean;
  /** URLs whose <lastmod> is inside the 14 days (or in the future), and URLs in the list. */
  recent: number;
  total: number;
  /** Why not: too many recent dates bunched into one day, or one served/build-time stamp on most pages. */
  reason?: "recent" | "stamped";
  /** For "stamped": how many URLs share the stamp. */
  stamped?: number;
}

/**
 * Whether a page list's <lastmod> dates can say which pages are new. Many generators stamp every
 * URL with the time the sitemap was served or built (spatie/laravel-sitemap defaults to now(),
 * Next's sitemap.ts examples use new Date(), a static build writes its build time), and a plugin
 * that touches every post moves them all at once. Taken at their word, every old page without
 * impressions became a "new page not indexed": 400 years-old URLs stamped today read as 400 new
 * pages and took 10 inspections an open, 50 a day. Not trusted when
 *   recent   at least 25 URLs and a quarter of the list carry a <lastmod> from the last 14 days,
 *            and half of those fall inside one day — a site publishing a lot spreads its dates
 *            out (a news site at 100 a day stays trusted), a stamp does not;
 *   stamped  at least 5 URLs and half the list carry one stamp: a time within minutes of the
 *            fetch (or later), today's date with no time, or one shared minute with a time of day.
 * The pass then finds new pages from our own first sightings only (newZeroImpressionUrls).
 */
export function lastmodTrust(lastmods: (number | null)[], now: number, days: number = NEW_PAGE_DAYS): LastmodTrust {
  const total = lastmods.length;
  const since = now - days * DAY_MS;
  const today = ymd(now);
  const recentStamps: number[] = [];
  let atFetch = 0;
  const sameMinute = new Map<number, number>();
  for (const t of lastmods) {
    if (t === null || !Number.isFinite(t) || t < since) continue;
    recentStamps.push(t);
    const midnight = t % DAY_MS === 0;
    if (t >= now - STAMP_WINDOW_MS || (midnight && ymd(t) === today)) atFetch++;
    if (!midnight) {
      const minute = Math.floor(t / 60_000);
      sameMinute.set(minute, (sameMinute.get(minute) ?? 0) + 1);
    }
  }
  const recent = recentStamps.length;
  if (recent >= LASTMOD_RECENT_MIN && recent >= total * LASTMOD_RECENT_SHARE) {
    // The most stamps inside any 24 hours (a sliding window over the sorted stamps).
    recentStamps.sort((a, b) => a - b);
    let most = 0;
    for (let i = 0, j = 0; j < recentStamps.length; j++) {
      while (recentStamps[j] - recentStamps[i] >= DAY_MS) i++;
      most = Math.max(most, j - i + 1);
    }
    if (most >= recent * LASTMOD_BURST_SHARE) return { trusted: false, recent, total, reason: "recent" };
  }
  let stamped = atFetch;
  for (const n of sameMinute.values()) stamped = Math.max(stamped, n);
  if (stamped >= LASTMOD_STAMP_MIN && stamped >= total * LASTMOD_STAMP_SHARE) return { trusted: false, recent, total, reason: "stamped", stamped };
  return { trusted: true, recent, total };
}

/**
 * New pages on the site with no impressions in the current window, newest first. New means our
 * own (non-baseline) first sighting is within 14 days of `now`, or — when the list's dates can be
 * trusted (`lastmod`; by default lastmodTrust over this same list) — the sitemap's <lastmod> is; a
 * <lastmod> in the future counts as today. Each one says which of the two made it new (`basis`).
 */
export function newZeroImpressionUrls(
  universe: UniverseUrl[],
  impressionsOf: (url: string) => number,
  now: number,
  opts: { days?: number; lastmod?: boolean } = {},
): { url: string; at: number; basis: NewBasis }[] {
  const days = opts.days ?? NEW_PAGE_DAYS;
  const since = now - days * DAY_MS;
  const useLastmod = opts.lastmod ?? lastmodTrust(universe.map((u) => u.lastmod), now, days).trusted;
  const out: { url: string; at: number; basis: NewBasis }[] = [];
  for (const u of universe) {
    const modified = useLastmod && u.lastmod !== null && Number.isFinite(u.lastmod) ? Math.min(u.lastmod, now) : -Infinity;
    const seen = u.trusted && u.firstSeen ? Math.min(dayMs(u.firstSeen), now) : -Infinity;
    const recentSeen = seen >= since;
    const at = Math.max(recentSeen ? seen : -Infinity, modified >= since ? modified : -Infinity);
    if (!Number.isFinite(at)) continue;
    if (impressionsOf(u.url) > 0) continue;
    out.push({ url: u.url, at, basis: recentSeen ? "seen" : "lastmod" });
  }
  out.sort((a, b) => b.at - a.at || byText(a.url, b.url));
  return out;
}

/**
 * What Google said about each new zero-impression URL: indexed (it may just have no impressions
 * yet), not indexed (with its coverage state), or pending — never inspected.
 */
export function classifyNew(
  urls: { url: string; at: number; basis?: NewBasis }[],
  inspections: Map<string, IndexationPage>,
): NotIndexedEntry[] {
  return urls.map(({ url, at, basis }) => {
    const base = basis ? { url, at, basis } : { url, at };
    const page = inspections.get(url) ?? inspections.get(urlMatchKey(url));
    if (!page || (!page.inspectedAt && !page.coverageState && !page.verdict)) return { ...base, status: "pending" };
    const status = statusFromInspection(page);
    return {
      ...base,
      status: status === "indexed" ? "indexed" : "not_indexed",
      coverageState: page.coverageState,
      inspectedAt: page.inspectedAt,
    };
  });
}

/** New pages without impressions per state, split by what made them new. */
export type EntryCounts = Record<NotIndexedStatus, Record<NewBasis, number>>;

const STATUSES: NotIndexedStatus[] = ["not_indexed", "indexed", "pending"];
const BASES: NewBasis[] = ["seen", "lastmod"];
const noCounts = (): EntryCounts => ({ not_indexed: { seen: 0, lastmod: 0 }, indexed: { seen: 0, lastmod: 0 }, pending: { seen: 0, lastmod: 0 } });

export function countEntries(entries: NotIndexedEntry[]): EntryCounts {
  const out = noCounts();
  for (const e of entries) {
    if (STATUSES.includes(e.status)) out[e.status][e.basis === "lastmod" ? "lastmod" : "seen"]++;
  }
  return out;
}

/**
 * The whole list's counts after a top-up changed some of the entries a row keeps: the kept
 * entries' old counts out, their new ones in. Only kept entries can change between full passes,
 * so the totals stay exact without the list.
 */
export function shiftCounts(total: EntryCounts, before: NotIndexedEntry[], after: NotIndexedEntry[]): EntryCounts {
  const was = countEntries(before);
  const now = countEntries(after);
  const out = noCounts();
  for (const s of STATUSES) {
    for (const b of BASES) out[s][b] = Math.max(0, (Number(total?.[s]?.[b]) || 0) - was[s][b] + now[s][b]);
  }
  return out;
}

/**
 * The entries a row keeps out of a pass's whole list (newest first, at most `max`): the newest
 * page Google confirmed not indexed and the newest one not checked yet (the card features one of
 * them), then what a per-open top-up may inspect next in the order it would, then the rest of
 * the confirmed ones. The card's counts come from the whole list (countEntries), never from this.
 */
export function keepForTopUp(entries: NotIndexedEntry[], now: number, max: number): NotIndexedEntry[] {
  if (entries.length <= max) return entries;
  const keep = new Set<string>();
  for (const status of ["not_indexed", "pending"] as const) {
    const first = entries.find((e) => e.status === status);
    if (first) keep.add(first.url);
  }
  for (const url of inspectCandidates(entries, now)) {
    if (keep.size >= max) break;
    keep.add(url);
  }
  for (const e of entries) {
    if (keep.size >= max) break;
    if (e.status === "not_indexed") keep.add(e.url);
  }
  return entries.filter((e) => keep.has(e.url));
}

/**
 * Whether a child sitemap an index lists may be fetched for this property: on its own host or a
 * subdomain of it (www. aside). The index is the site's to write, the child <loc> is just text in
 * it, and this runs on every dashboard open without the user asking.
 */
export function sitemapHostAllowed(siteUrl: string): (url: string) => boolean {
  let base = "";
  try {
    base = siteUrl.startsWith("sc-domain:") ? siteUrl.slice(10).trim().toLowerCase() : new URL(siteUrl).hostname.toLowerCase();
  } catch {
    base = "";
  }
  base = base.replace(/^www\./, "").replace(/:\d+$/, "");
  return (url: string) => {
    if (!base) return false;
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return false;
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      return host === base || host.endsWith(`.${base}`);
    } catch {
      return false;
    }
  };
}

/**
 * A page list read in part because of the caps (50 sitemap files, 5,000 URLs): how many of the
 * sitemap files it lists were read, newest first. `read` equal to `files` means the URL cap cut
 * the list inside the files that were read.
 */
export interface PartialRead {
  read: number;
  files: number;
}

/**
 * Which URLs to spend inspection on: never-inspected ones first (newest first), then pages Google
 * said were not indexed more than a week ago — the same 7-day rule as the Indexation page, which
 * shares the quota.
 */
export function inspectCandidates(entries: NotIndexedEntry[], now: number, staleDays = 7): string[] {
  const pending = entries.filter((e) => e.status === "pending").map((e) => e.url);
  const recheck = entries
    .filter((e) => e.status === "not_indexed" && e.inspectedAt && now - Date.parse(e.inspectedAt) > staleDays * DAY_MS)
    .map((e) => e.url);
  return [...pending, ...recheck];
}

export interface InspectTally {
  /** UTC day the count belongs to. */
  day: string;
  count: number;
}

export const tallyToday = (tally: InspectTally | null | undefined, today: string): number =>
  tally && tally.day === today ? Math.max(0, tally.count) : 0;

export const addToTally = (tally: InspectTally | null | undefined, today: string, n: number): InspectTally => ({
  day: today,
  count: tallyToday(tally, today) + Math.max(0, n),
});

/**
 * How many URL inspections this open may spend: at most 10 per open, at most 50 a day for the
 * dashboard, and never more than what is left of the property's 2,000/day — a counter the
 * Indexation page spends from too.
 */
export function inspectionBudget(o: {
  insightsUsedToday: number;
  sharedUsedToday: number;
  sharedLimit: number;
  perOpen?: number;
  perDay?: number;
}): number {
  const perOpen = o.perOpen ?? INSPECT_PER_OPEN;
  const perDay = o.perDay ?? INSPECT_PER_DAY;
  const budget = Math.min(perOpen, perDay - o.insightsUsedToday, o.sharedLimit - o.sharedUsedToday);
  // A count read back as NaN (a malformed stored tally) must close the budget, not open it.
  return Number.isFinite(budget) ? Math.max(0, budget) : 0;
}
