/**
 * The made-up Bing Webmaster Tools numbers, built from the same made-up Search Console (../search.ts), so
 * the two engines agree the way real ones do:
 *
 *   daily totals    6.8–7.6% of Google's clicks and 9.5–10.5% of its impressions, day by day, for 16 months
 *   weekly rows     Google's queries and pages for each week (Friday-ending, Pacific), each scaled by its
 *                   own share; positions are whole numbers, some better than Google's and some worse;
 *                   three searches only Bing has
 *   query pages     a query's weekly numbers split over Google's pages for it, so they add up exactly
 *   crawl           180 days, from the site's pages (../site.ts); issues from its redirects, 404s,
 *                   robots.txt blocks and server errors; links; two sitemaps; the submission quota
 *
 * blog.example.com isn't in the Bing account, to show that state. Like the Google host, a request for an
 * earlier day (../asof.ts) gets Bing's answers as of that day.
 */

import { daysAgo } from "../asof";
import { dailyTotals, searchAnalytics, spread, type SearchRow } from "../search";
import { pagesOf, sitemapsOf, urlOf, type SitePage } from "../site";
import { PROPERTIES, day, iso, seeded } from "../world";

/** Bing's newest day: two days ago, like Search Console's newest final day. */
export const LAG = 2;
/** 16 months of traffic, query and page rows; 6 months of crawl stats. */
export const HISTORY_DAYS = 487;
export const CRAWL_DAYS = 180;
/** A new site's submission quota. */
export const DAILY_QUOTA = 100;
export const MONTHLY_QUOTA = 1300;

export interface BingSampleSite {
  /** The site as Bing names it. */
  url: string;
  host: string;
  /** The Search Console property whose numbers it follows. */
  property: string;
}

export const BING_SAMPLE_SITES: BingSampleSite[] = [
  { url: "https://example.com/", host: "example.com", property: "sc-domain:example.com" },
  { url: "https://shop.example.com/", host: "shop.example.com", property: "https://shop.example.com/" },
];

/** The account's site for a siteUrl parameter, however it's written ("https://example.com", "\"https://example.com/\""). */
export function findSite(raw: string | null): BingSampleSite | undefined {
  if (!raw) return undefined;
  const value = raw.trim().replace(/^"(.*)"$/, "$1").toLowerCase();
  return BING_SAMPLE_SITES.find((s) => s.url === value || s.url === `${value}/`);
}

/* ── days and their Pacific midnights ────────────────────────────────────── */

const DAY_MS = 86_400_000;
const offsets = new Map<string, number>();
const pacific = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "longOffset" });

/** Pacific's offset at the start of a day, in minutes (-480 in winter, -420 in summer). */
export function pacificOffset(date: string): number {
  let minutes = offsets.get(date);
  if (minutes === undefined) {
    // 08:00 UTC is midnight in winter and 01:00 in summer: on both switch days, midnight's own offset.
    const zone = pacific.formatToParts(new Date(`${date}T08:00:00Z`)).find((p) => p.type === "timeZoneName")?.value ?? "GMT-08:00";
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(zone);
    minutes = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : -480;
    offsets.set(date, minutes);
  }
  return minutes;
}

/** The instant a Pacific day starts, as Bing writes its dates: "/Date(1764576000000-0800)/". */
export function bingDate(date: string, extraMs = 0): string {
  const offset = pacificOffset(date);
  const ms = Date.parse(`${date}T00:00:00Z`) - offset * 60_000 + extraMs;
  const abs = Math.abs(offset);
  return `/Date(${ms}${offset < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")})/`;
}

const addDays = (date: string, n: number) => iso(new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS));

/** Which days Bing has: as of today, or as of the earlier day a request is about. */
export interface Clock {
  /** The real time now: Search Console's made-up data is built as of today, as in hosts/google.ts. */
  now: Date;
  ago: number;
  /** Bing's newest and oldest days. */
  last: string;
  first: string;
}

export function bingClock(now = new Date(), ago = daysAgo()): Clock {
  const last = iso(day(ago + LAG, now));
  return { now, ago, last, first: addDays(last, -(HISTORY_DAYS - 1)) };
}

const clockId = (c: Clock) => `${iso(c.now)}|${c.ago}`;
/** Answers are kept for the day they're about, like ../search.ts keeps its dataset. */
const cache = new Map<string, unknown>();
function kept<T>(id: string, make: () => T): T {
  if (cache.size > 400) cache.clear();
  if (!cache.has(id)) cache.set(id, make());
  return cache.get(id) as T;
}

/* ── daily totals ────────────────────────────────────────────────────────── */

export interface SampleDay {
  date: string;
  clicks: number;
  impressions: number;
}

const shareOf = (site: BingSampleSite) => PROPERTIES.find((p) => p.siteUrl === site.property)?.share ?? 1;

/** Bing's daily clicks and impressions, oldest first. */
export function bingDaily(site: BingSampleSite, clock: Clock): SampleDay[] {
  return kept(`daily|${site.url}|${clockId(clock)}`, () => {
    const google = dailyTotals(shareOf(site), clock.now);
    const n = google.clicks.length;
    const out: SampleDay[] = [];
    for (let t = 0; t < n; t += 1) {
      const date = iso(day(n - 1 - t, clock.now));
      if (date < clock.first || date > clock.last) continue;
      const c = 0.072 + (seeded(`bing clicks ${site.host} ${date}`) - 0.5) * 0.008;
      const i = 0.1 + (seeded(`bing impressions ${site.host} ${date}`) - 0.5) * 0.01;
      out.push({ date, clicks: Math.round(google.clicks[t] * c), impressions: Math.round(google.impressions[t] * i) });
    }
    return out;
  });
}

/* ── weekly rows ─────────────────────────────────────────────────────────── */

/** The week's date (a Friday, its last day) for every whole week Bing has, oldest first. */
export function bingWeeks(clock: Clock): string[] {
  const last = new Date(`${clock.last}T00:00:00Z`);
  const back = (last.getUTCDay() - 5 + 7) % 7;
  const out: string[] = [];
  for (let friday = addDays(clock.last, -back); addDays(friday, -6) >= clock.first; friday = addDays(friday, -7)) out.unshift(friday);
  return out;
}

export interface SampleRow {
  /** The query, or the page URL. */
  key: string;
  clicks: number;
  impressions: number;
  /** Whole numbers; -1 for the click position when there were no clicks. */
  position: number;
  clickPosition: number;
}

/** Where some of the main queries rank on Bing against Google: better (-) or worse (+). */
const POSITION_MOVE: Record<string, number> = {
  "best trail running shoes": -1,
  "how to waterproof a tent": 2,
  "ultralight backpack": -2,
  "hiking boots vs trail runners": 0,
  "down vs synthetic jacket": 1,
  "how to clean a sleeping bag": -1,
  "best camping stove": 3,
  "what to pack for a day hike": -1,
};
const MOVES = [-2, -1, -1, 0, 0, 0, 1, 1, 2, 3];
export const positionMove = (key: string): number => POSITION_MOVE[key] ?? MOVES[Math.floor(seeded(`bing move ${key}`) * MOVES.length)];
const clickShare = (key: string) => 0.068 * (0.55 + seeded(`bing click share ${key}`) * 0.9);
const seenShare = (key: string) => 0.095 * (0.7 + seeded(`bing seen share ${key}`) * 0.6);
/** Rounds down or up, the same way every time for the same text. */
const whole = (x: number, salt: string) => Math.max(0, Math.floor(x + seeded(salt)));
const bingPosition = (google: number, key: string) => Math.max(1, Math.round(google + positionMove(key)));
const clickPositionOf = (position: number, clicks: number, key: string) => (clicks > 0 ? Math.max(1, position - (seeded(`bing click pos ${key}`) < 0.4 ? 1 : 0)) : -1);

/** Searches only Bing has, as [query, page path, weekly clicks, weekly impressions, position]. */
const BING_ONLY: Record<string, [string, string, number, number, number][]> = {
  "example.com": [
    ["example outdoors promo code", "/help/discounts", 14, 120, 2],
    ["trail gear checklist printable", "/blog/camping-checklist", 9, 210, 5],
    ["is example outdoors legit", "/reviews", 6, 75, 3],
  ],
  "shop.example.com": [["example outdoors shop shipping times", "/pages/shipping", 5, 60, 2]],
};
export const bingOnlyQueries = (site: BingSampleSite): string[] => (BING_ONLY[site.host] ?? []).map(([q]) => q);

const TOP_QUERIES = 150;
const TOP_PAGES = 100;

const google = (site: BingSampleSite, clock: Clock, friday: string, dimension: "query" | "page", query?: string): SearchRow[] =>
  searchAnalytics(
    site.property,
    {
      startDate: addDays(friday, -6),
      endDate: friday,
      dimensions: [dimension],
      rowLimit: 25000,
      ...(query ? { dimensionFilterGroups: [{ filters: [{ dimension: "query", operator: "equals", expression: query }] }] } : {}),
    },
    clock.now,
  ).rows ?? [];

/** Keeps a week's rows under Bing's own totals for those seven days (the rows are its top searches only). */
function underTotals(rows: SampleRow[], site: BingSampleSite, clock: Clock, friday: string): SampleRow[] {
  const days = bingDaily(site, clock).filter((d) => d.date > addDays(friday, -7) && d.date <= friday);
  const room = { clicks: days.reduce((s, d) => s + d.clicks, 0) * 0.9, impressions: days.reduce((s, d) => s + d.impressions, 0) * 0.9 };
  const sum = { clicks: rows.reduce((s, r) => s + r.clicks, 0), impressions: rows.reduce((s, r) => s + r.impressions, 0) };
  const fc = sum.clicks > room.clicks ? room.clicks / sum.clicks : 1;
  const fi = sum.impressions > room.impressions ? room.impressions / sum.impressions : 1;
  if (fc === 1 && fi === 1) return rows;
  return rows
    .map((r) => {
      const impressions = Math.floor(r.impressions * fi);
      const clicks = Math.min(impressions, Math.floor(r.clicks * fc));
      return { ...r, clicks, impressions, clickPosition: clicks > 0 ? r.clickPosition : -1 };
    })
    .filter((r) => r.impressions > 0);
}

const byClicks = (a: SampleRow, b: SampleRow) => b.clicks - a.clicks || b.impressions - a.impressions || (a.key < b.key ? -1 : 1);

/** One week of Bing's top queries. */
function queryWeek(site: BingSampleSite, clock: Clock, friday: string): SampleRow[] {
  const rows: SampleRow[] = [];
  for (const g of google(site, clock, friday, "query")) {
    const q = g.keys?.[0];
    if (!q) continue;
    const impressions = whole(g.impressions * seenShare(q), `bing seen ${q} ${friday}`);
    if (!impressions) continue;
    const clicks = Math.min(impressions, whole(g.clicks * clickShare(q), `bing click ${q} ${friday}`));
    const position = bingPosition(g.position, q);
    rows.push({ key: q, clicks, impressions, position, clickPosition: clickPositionOf(position, clicks, q) });
  }
  for (const [q, , clicks, impressions, position] of BING_ONLY[site.host] ?? []) {
    const wave = 0.8 + seeded(`bing only ${q} ${friday}`) * 0.4;
    const seen = Math.round(impressions * wave), got = Math.min(seen, Math.round(clicks * wave));
    rows.push({ key: q, clicks: got, impressions: seen, position, clickPosition: clickPositionOf(position, got, q) });
  }
  return underTotals(rows.sort(byClicks).slice(0, TOP_QUERIES), site, clock, friday);
}

/** Every week's top queries (GetQueryStats), keyed by the week's Friday. */
export function bingQueryWeeks(site: BingSampleSite, clock: Clock): Map<string, SampleRow[]> {
  return kept(`queries|${site.url}|${clockId(clock)}`, () => new Map(bingWeeks(clock).map((f) => [f, queryWeek(site, clock, f)])));
}

/** Every week's top pages (GetPageStats): the URL is the key. */
export function bingPageWeeks(site: BingSampleSite, clock: Clock): Map<string, SampleRow[]> {
  return kept(`pages|${site.url}|${clockId(clock)}`, () => {
    const out = new Map<string, SampleRow[]>();
    for (const friday of bingWeeks(clock)) {
      const rows: SampleRow[] = [];
      for (const g of google(site, clock, friday, "page")) {
        const page = g.keys?.[0];
        if (!page) continue;
        const impressions = whole(g.impressions * seenShare(page), `bing seen ${page} ${friday}`);
        if (!impressions) continue;
        const clicks = Math.min(impressions, whole(g.clicks * clickShare(page), `bing click ${page} ${friday}`));
        const position = bingPosition(g.position, page);
        rows.push({ key: page, clicks, impressions, position, clickPosition: clickPositionOf(position, clicks, page) });
      }
      out.set(friday, underTotals(rows.sort(byClicks).slice(0, TOP_PAGES), site, clock, friday));
    }
    return out;
  });
}

/**
 * One query's pages, week by week (GetQueryPageStats): its own weekly numbers split over the pages Google
 * shows for it that week, so they always add up to the query's row. Unknown queries have none.
 */
export function bingQueryPages(site: BingSampleSite, clock: Clock, query: string): Map<string, SampleRow[]> {
  return kept(`query pages|${site.url}|${clockId(clock)}|${query}`, () => {
    const out = new Map<string, SampleRow[]>();
    const only = (BING_ONLY[site.host] ?? []).find(([q]) => q === query);
    for (const [friday, rows] of bingQueryWeeks(site, clock)) {
      const own = rows.find((r) => r.key === query);
      if (!own) continue;
      if (only) {
        out.set(friday, [{ ...own, key: `https://${site.host}${only[1]}` }]);
        continue;
      }
      const pages = google(site, clock, friday, "page", query);
      if (!pages.length) continue;
      const seen = spread(own.impressions, pages.map((p) => p.impressions));
      const got = spread(own.clicks, pages.map((p) => p.clicks + 0.01), seen);
      const split: SampleRow[] = pages
        .map((p, i) => {
          const position = Math.max(1, Math.round(p.position + positionMove(query)));
          return { key: p.keys?.[0] ?? "", clicks: got[i], impressions: seen[i], position, clickPosition: clickPositionOf(position, got[i], `${query} ${p.keys?.[0]}`) };
        })
        .filter((r) => r.key && r.impressions > 0);
      if (split.length) out.set(friday, split.sort(byClicks));
    }
    return out;
  });
}

/* ── crawl, issues, links, sitemaps ──────────────────────────────────────── */

export interface SampleCrawlDay {
  date: string;
  crawled: number;
  inIndex: number;
  inLinks: number;
  code2xx: number;
  code301: number;
  code302: number;
  code4xx: number;
  code5xx: number;
  timeouts: number;
  dnsFailures: number;
  blocked: number;
  malware: number;
  other: number;
  errors: number;
}

/** 180 days of crawling, oldest first. */
export function bingCrawl(site: BingSampleSite, clock: Clock): SampleCrawlDay[] {
  return kept(`crawl|${site.url}|${clockId(clock)}`, () => {
    const n = pagesOf(site.host).length;
    const out: SampleCrawlDay[] = [];
    for (let i = 0; i < CRAWL_DAYS; i += 1) {
      const date = addDays(clock.last, -(CRAWL_DAYS - 1 - i)), t = i / (CRAWL_DAYS - 1), r = (what: string) => seeded(`bing ${what} ${site.host} ${date}`);
      const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
      const crawled = Math.round(n * (0.3 + 0.25 * r("crawl")) * (weekend ? 0.8 : 1));
      const code301 = Math.floor(crawled * 0.025 * r("301"));
      const code302 = r("302") < 0.3 ? 1 : 0;
      const code4xx = 1 + Math.floor(r("4xx") * 4) + (r("4xx spike") < 0.04 ? 9 : 0);
      const code5xx = r("5xx") < 0.1 ? 1 + Math.floor(r("5xx n") * 3) : 0;
      const timeouts = r("timeout") < 0.08 ? 1 : 0;
      // One bad morning for the site's name servers.
      const dnsFailures = date === addDays(clock.last, -41) ? 3 : 0;
      const other = r("other") < 0.05 ? 1 : 0;
      const code2xx = Math.max(0, crawled - code301 - code302 - code4xx - code5xx - timeouts - dnsFailures - other);
      out.push({
        date,
        crawled,
        inIndex: Math.round(n * (0.84 + 0.08 * t) + (r("index") - 0.5) * 4),
        inLinks: Math.round(n * 4.4 * (0.95 + 0.1 * t)),
        code2xx,
        code301,
        code302,
        code4xx,
        code5xx,
        timeouts,
        dnsFailures,
        blocked: 2 + Math.floor(r("blocked") * 3),
        malware: 0,
        other,
        errors: code4xx + code5xx + timeouts + dnsFailures,
      });
    }
    return out;
  });
}

export interface SampleIssue {
  url: string;
  httpCode: number;
  inLinks: number;
  issues: number;
}

/** The site's redirects, 404s, robots.txt blocks and server errors, as Bing's flags. */
export function bingCrawlIssues(site: BingSampleSite): SampleIssue[] {
  const flags: Partial<Record<SitePage["reason"], [code: number, issues: number]>> = { redirect: [301, 1], gone: [404, 4], robots: [0, 16], failed: [500, 8] };
  const out: SampleIssue[] = [];
  for (const page of pagesOf(site.host)) {
    const f = flags[page.reason];
    if (f) out.push({ url: urlOf(page), httpCode: f[0], inLinks: Math.floor(seeded(`bing inlinks ${page.path}`) * 40), issues: f[1] });
  }
  if (site.host === "shop.example.com") out.push({ url: "https://shop.example.com/products/old-tent-2023", httpCode: 404, inLinks: 6, issues: 4 });
  // A page Bing timed out on and that robots.txt also keeps from it, to show two flags at once.
  if (site.host === "example.com") out.push({ url: "https://example.com/search/tents?page=2", httpCode: 0, inLinks: 3, issues: 16 | 256 });
  return out;
}

const LINKS_PER_PAGE = 20;

/** The site's pages with links to them, most first, one page of results at a time (GetLinkCounts). */
export function bingLinks(site: BingSampleSite, page: number): { links: { url: string; count: number }[]; totalPages: number } {
  const all = kept(`links|${site.url}`, () =>
    pagesOf(site.host)
      .filter((p) => p.reason === "live" || p.reason === "submitted")
      .map((p) => ({ url: urlOf(p), count: p.path === "/" ? 640 : Math.round(3 + 180 * Math.pow(seeded(`bing links ${p.path}`), 2)) }))
      .sort((a, b) => b.count - a.count || (a.url < b.url ? -1 : 1)),
  );
  return { links: all.slice(page * LINKS_PER_PAGE, (page + 1) * LINKS_PER_PAGE), totalPages: Math.ceil(all.length / LINKS_PER_PAGE) };
}

export interface SampleFeed {
  url: string;
  urlCount: number;
  fileSize: number;
  lastCrawled: string;
  submitted: string;
}

/** Two sitemaps per site. */
export function bingFeeds(site: BingSampleSite, clock: Clock): SampleFeed[] {
  const maps = sitemapsOf(site.host, clock.ago).map((m) => ({ path: m.path, count: m.pages.length }));
  if (maps.length < 2) maps.push({ path: "/sitemap-products.xml", count: pagesOf(site.host).filter((p) => p.path.startsWith("/products/")).length });
  return maps.slice(0, 2).map((m, i) => ({
    url: `https://${site.host}${m.path}`,
    urlCount: m.count,
    fileSize: 180 + m.count * 152,
    lastCrawled: bingDate(addDays(clock.last, -(1 + i)), Math.floor(seeded(`bing read ${m.path}`) * DAY_MS)),
    submitted: bingDate(addDays(clock.last, -(118 + i * 9)), Math.floor(seeded(`bing sent ${m.path}`) * DAY_MS)),
  }));
}

/* ── the submission quota (kept in memory) ───────────────────────────────── */

const QUOTA_KEY = "__rnSampleBingQuota";
const used = (): Map<string, number> => ((globalThis as Record<string, unknown>)[QUOTA_KEY] ??= new Map()) as Map<string, number>;

/** What's left today and this month (Bing's days are Pacific). */
export function bingQuota(site: BingSampleSite, clock: Clock): { daily: number; monthly: number } {
  const today = addDays(clock.last, LAG);
  return {
    daily: Math.max(0, DAILY_QUOTA - (used().get(`${site.url}|${today}`) ?? 0)),
    monthly: Math.max(0, MONTHLY_QUOTA - (used().get(`${site.url}|${today.slice(0, 7)}`) ?? 0)),
  };
}

export function spendQuota(site: BingSampleSite, clock: Clock, n: number): void {
  const today = addDays(clock.last, LAG);
  for (const key of [`${site.url}|${today}`, `${site.url}|${today.slice(0, 7)}`]) used().set(key, (used().get(key) ?? 0) + n);
}

/** Tests only: every quota back to full. */
export function resetSampleBingQuota(): void {
  used().clear();
}
