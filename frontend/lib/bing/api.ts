/**
 * The Bing Webmaster Tools methods the app uses, each turning Bing's wire rows (lib/bing/types *Wire)
 * into the app's (BingDay, BingWeekRow …). Rows whose date can't be read are dropped; numbers that
 * aren't numbers count as 0; a click position of -1 (no clicks) and a position of 0 become null.
 * Positions stay Bing's integers here: BING_POSITION_SCALE is applied where they're added up.
 *
 * String parameters are sent plain (siteUrl=https://example.com/), as third-party clients do; whether
 * Bing also wants them JSON-quoted is unverified.
 *
 * Server-only.
 */

import { bingCall } from "./client";
import { bingDay, decodeIssues } from "./core";
import type {
  BingCrawlDay,
  BingCrawlIssue,
  BingCrawlIssueWire,
  BingCrawlStatsWire,
  BingDay,
  BingFeedWire,
  BingLinkCountsWire,
  BingLinks,
  BingQueryStatsWire,
  BingQuota,
  BingQuotaWire,
  BingSiteInfo,
  BingSitemap,
  BingSiteWire,
  BingTrafficWire,
  BingWeekRow,
} from "./types";

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const byDate = <T extends { date: string }>(a: T, b: T) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const position = (v: unknown): number | null => {
  const n = num(v);
  return n > 0 ? n : null;
};

export async function getUserSites(key: string): Promise<BingSiteInfo[]> {
  const sites = list<BingSiteWire>(await bingCall("GetUserSites", { key }));
  return sites.filter((s) => typeof s?.Url === "string" && s.Url).map((s) => ({ url: s.Url, verified: s.IsVerified === true }));
}

export function toDays(rows: unknown): BingDay[] {
  const out = new Map<string, BingDay>();
  for (const r of list<BingTrafficWire>(rows)) {
    const date = bingDay(r?.Date);
    if (!date) continue;
    // One row per day; a repeated day is added in.
    const was = out.get(date);
    if (was) {
      was.clicks += num(r.Clicks);
      was.impressions += num(r.Impressions);
    } else out.set(date, { date, clicks: num(r.Clicks), impressions: num(r.Impressions) });
  }
  return [...out.values()].sort(byDate);
}

export function toWeekRows(rows: unknown): BingWeekRow[] {
  const out: BingWeekRow[] = [];
  for (const r of list<BingQueryStatsWire>(rows)) {
    const date = bingDay(r?.Date);
    if (!date || typeof r.Query !== "string" || !r.Query.trim()) continue;
    out.push({
      date,
      key: r.Query,
      clicks: num(r.Clicks),
      impressions: num(r.Impressions),
      clickPosition: position(r.AvgClickPosition),
      impressionPosition: position(r.AvgImpressionPosition),
    });
  }
  return out.sort(byDate);
}

export async function getTraffic(key: string, siteUrl: string): Promise<BingDay[]> {
  return toDays(await bingCall("GetRankAndTrafficStats", { key, params: { siteUrl } }));
}

export async function getQueryStats(key: string, siteUrl: string): Promise<BingWeekRow[]> {
  return toWeekRows(await bingCall("GetQueryStats", { key, params: { siteUrl } }));
}

/** The page URL comes back in `Query`. */
export async function getPageStats(key: string, siteUrl: string): Promise<BingWeekRow[]> {
  return toWeekRows(await bingCall("GetPageStats", { key, params: { siteUrl } }));
}

export async function getQueryPageStats(key: string, siteUrl: string, query: string): Promise<BingWeekRow[]> {
  return toWeekRows(await bingCall("GetQueryPageStats", { key, params: { siteUrl, query } }));
}

export function toCrawlDays(rows: unknown): BingCrawlDay[] {
  const out: BingCrawlDay[] = [];
  for (const r of list<BingCrawlStatsWire>(rows)) {
    const date = bingDay(r?.Date);
    if (!date) continue;
    out.push({
      date,
      crawled: num(r.CrawledPages),
      inIndex: num(r.InIndex),
      inLinks: num(r.InLinks),
      errors: num(r.CrawlErrors),
      blockedByRobots: num(r.BlockedByRobotsTxt),
      code2xx: num(r.Code2xx),
      code301: num(r.Code301),
      code302: num(r.Code302),
      code4xx: num(r.Code4xx),
      code5xx: num(r.Code5xx),
      timeouts: num(r.ConnectionTimeout),
      dnsFailures: num(r.DnsFailures),
      malware: num(r.ContainsMalware),
      otherCodes: num(r.AllOtherCodes),
    });
  }
  return out.sort(byDate);
}

export async function getCrawlStats(key: string, siteUrl: string): Promise<BingCrawlDay[]> {
  return toCrawlDays(await bingCall("GetCrawlStats", { key, params: { siteUrl } }));
}

export function toCrawlIssues(rows: unknown): BingCrawlIssue[] {
  return list<BingCrawlIssueWire>(rows)
    .filter((r) => typeof r?.Url === "string" && r.Url)
    .map((r) => ({ url: r.Url, httpCode: num(r.HttpCode), inLinks: num(r.InLinks), flags: num(r.Issues), issues: decodeIssues(num(r.Issues)) }))
    .sort((a, b) => b.inLinks - a.inLinks || (a.url < b.url ? -1 : 1));
}

export async function getCrawlIssues(key: string, siteUrl: string): Promise<BingCrawlIssue[]> {
  return toCrawlIssues(await bingCall("GetCrawlIssues", { key, params: { siteUrl } }));
}

export async function getLinkCounts(key: string, siteUrl: string, page = 0): Promise<BingLinks> {
  const d = (await bingCall<BingLinkCountsWire | null>("GetLinkCounts", { key, params: { siteUrl, page } })) ?? { Links: [], TotalPages: 0 };
  return {
    totalPages: num(d.TotalPages),
    pages: list<{ Count?: unknown; Url?: unknown }>(d.Links)
      .filter((l) => typeof l?.Url === "string" && l.Url)
      .map((l) => ({ url: l.Url as string, count: num(l.Count) }))
      .sort((a, b) => b.count - a.count),
  };
}

export function toSitemaps(rows: unknown): BingSitemap[] {
  return list<BingFeedWire>(rows)
    .filter((f) => typeof f?.Url === "string" && f.Url)
    .map((f) => ({
      url: f.Url,
      type: typeof f.Type === "string" ? f.Type : "",
      status: typeof f.Status === "string" ? f.Status : "",
      urlCount: num(f.UrlCount),
      fileSize: num(f.FileSize),
      compressed: f.Compressed === true,
      lastCrawled: bingDay(f.LastCrawled),
      submitted: bingDay(f.Submitted),
    }));
}

export async function getFeeds(key: string, siteUrl: string): Promise<BingSitemap[]> {
  return toSitemaps(await bingCall("GetFeeds", { key, params: { siteUrl } }));
}

export async function getQuota(key: string, siteUrl: string): Promise<BingQuota> {
  const d = await bingCall<BingQuotaWire | null>("GetUrlSubmissionQuota", { key, params: { siteUrl } });
  return { daily: num(d?.DailyQuota), monthly: num(d?.MonthlyQuota) };
}

/** Up to 500 URLs of the site, within its quota. Bing answers `{"d":null}`. */
export async function submitUrlBatch(key: string, siteUrl: string, urlList: string[]): Promise<void> {
  await bingCall<null>("SubmitUrlBatch", { key, body: { siteUrl, urlList } });
}
