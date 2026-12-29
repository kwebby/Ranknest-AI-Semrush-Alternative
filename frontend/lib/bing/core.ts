/**
 * Small pure helpers for Bing Webmaster Tools data:
 *
 *   dates      "/Date(1316156400000-0700)/" → the calendar day, using the offset it carries
 *   sites      which Bing site matches a Search Console property, by host (like GA4 streams in
 *              lib/ga/report.ts): sc-domain:x, https://x/ and https://www.x/ all match x
 *   windows    the same two 28-day windows as the Search Console dataset, and the weekly buckets
 *              whose date falls inside each
 *   issues     GetCrawlIssues' flags in words
 *   position   BING_POSITION_SCALE: Bing's integer positions may be ×1 or ×10 (not checked)
 *
 * Pure: client-safe.
 */

import { propertyDisplayName, propertyShape } from "@/lib/gsc/core";
import type { DateWindow } from "@/lib/gsc/types";
import type { BingMatch, BingSiteInfo } from "./types";

/* ── position scale ──────────────────────────────────────────────────────── */

/**
 * What a Bing position is multiplied by to read like Search Console's. Microsoft's own sample shows
 * 17 and 18, one older client divides by 10, and a 2026 one shows 8, 7, 5. Until it's
 * checked against a real account's Avg. Position, it stays 1: the one place to change it.
 */
export const BING_POSITION_SCALE = 1;

/** A Bing position as Search Console would show it, or null for none (0, -1, missing). */
export function scalePosition(raw: number | null | undefined, scale: number = BING_POSITION_SCALE): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw) || raw <= 0) return null;
  return raw * scale;
}

/** Bing positions are shown with at most one decimal. */
export const oneDecimal = (n: number | null): number | null => (n === null ? null : Math.round(n * 10) / 10);

/* ── dates ───────────────────────────────────────────────────────────────── */

export interface BingDate {
  /** ms since 1970 UTC. */
  ms: number;
  /** The offset Bing wrote, in minutes east of UTC (-420 for -0700). null when it wrote none (UTC). */
  offsetMinutes: number | null;
  /** The calendar day at that offset: "2011-09-16". */
  day: string;
}

/** .NET's DateTime.MinValue (and anything before 1900) means "no date". */
const EARLIEST_MS = Date.UTC(1900, 0, 1);

/**
 * "/Date(1316156400000-0700)/" (also with the escaped slashes, or none) → its instant and its day at
 * the offset it carries, never the machine's time zone. No offset means UTC. MinValue, junk, or
 * anything before 1900 → null. A plain "2026-11-30" (or an ISO time) is read as that day.
 */
export function parseBingDate(raw: unknown): BingDate | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^\\?\//, "").replace(/\\?\/$/, "").trim();
  const m = /^Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)$/.exec(text);
  if (m) {
    const ms = Number(m[1]);
    if (!Number.isFinite(ms) || ms < EARLIEST_MS) return null;
    // No zone is more than 14 hours from UTC, and an hour has 60 minutes: anything else is junk.
    if (m[3] && m[4] && (Number(m[3]) > 14 || Number(m[4]) > 59)) return null;
    const offsetMinutes = m[2] && m[3] && m[4] ? (m[2] === "-" ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4])) : null;
    const day = new Date(ms + (offsetMinutes ?? 0) * 60_000).toISOString().slice(0, 10);
    return { ms, offsetMinutes, day };
  }
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/.exec(text);
  if (iso) {
    const zone = (iso[3] ?? "Z").replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
    const ms = Date.parse(iso[2] ? `${iso[1]}T${iso[2]}${zone}` : `${iso[1]}T00:00:00Z`);
    if (!Number.isFinite(ms) || ms < EARLIEST_MS) return null;
    return { ms, offsetMinutes: null, day: iso[1] };
  }
  return null;
}

/** The day only, or null. */
export const bingDay = (raw: unknown): string | null => parseBingDate(raw)?.day ?? null;

/** ms and an offset in minutes → Bing's own "/Date(ms-hhmm)/" (the sample host writes these). */
export function formatBingDate(ms: number, offsetMinutes: number | null): string {
  if (offsetMinutes === null) return `/Date(${ms})/`;
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  return `/Date(${ms}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")})/`;
}

/* ── sites ───────────────────────────────────────────────────────────────── */

/** "WWW.Example.com." → "example.com". */
export const bareHost = (host: string): string => host.trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

/** The host a Bing site URL or a Search Console property is about, bare. null when it has none. */
export function siteHost(url: string): string | null {
  const value = url.trim();
  if (/^sc-domain:/i.test(value)) return bareHost(value.slice("sc-domain:".length)) || null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname ? bareHost(u.hostname) : null;
  } catch {
    return null;
  }
}

/** "https://www.example.com/" → "www.example.com", for sentences. */
export function siteName(url: string): string {
  return url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "");
}

/**
 * The host a Bing site URL or a Search Console property is about, bare, with its port when it isn't the
 * default one: "example.com", "example.com:8080". A site on another port is another site. null when it
 * has no host.
 */
export function siteHostPort(url: string): string | null {
  const value = url.trim();
  if (/^sc-domain:/i.test(value)) return bareHost(value.slice("sc-domain:".length)) || null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // URL drops a default port (":443" on https, ":80" on http) by itself.
    return u.hostname ? `${bareHost(u.hostname)}${u.port ? `:${u.port}` : ""}` : null;
  } catch {
    return null;
  }
}

/** The path a Bing site or a property covers: "/" for a domain property or a site's root, "/blog/" … */
export function sitePath(url: string): string {
  const value = url.trim();
  if (/^sc-domain:/i.test(value)) return "/";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).pathname || "/";
  } catch {
    return "/";
  }
}

/** Whether a Bing site's path covers every page under `path`, on a segment boundary (/blog/ never covers /blogger). */
export function pathCovers(sitePathname: string, path: string): boolean {
  if (sitePathname === "/" || sitePathname === "") return true;
  const base = sitePathname.endsWith("/") ? sitePathname : `${sitePathname}/`;
  return path === sitePathname || path.startsWith(base);
}

/** Whether a Bing site covers all of a property (its root, or a folder that holds the property's own path). */
export const bingSiteCovers = (bingSite: string, property: string): boolean => pathCovers(sitePath(bingSite), sitePath(property));

/**
 * Which of these candidates to use: the property's own URL, then a site that covers all of the property
 * (a root, never a folder standing in for the whole site), then https, then the bare host, then the
 * shortest.
 */
function better(property: string, a: BingSiteInfo, b: BingSiteInfo): number {
  const exact = (s: BingSiteInfo) => (s.url === property ? 0 : 1);
  const covering = (s: BingSiteInfo) => (bingSiteCovers(s.url, property) ? 0 : 1);
  const secure = (s: BingSiteInfo) => (/^https:/i.test(s.url) ? 0 : 1);
  const bare = (s: BingSiteInfo) => (/^[a-z]+:\/\/www\./i.test(s.url) ? 1 : 0);
  return exact(a) - exact(b) || covering(a) - covering(b) || secure(a) - secure(b) || bare(a) - bare(b) || a.url.length - b.url.length || (a.url < b.url ? -1 : 1);
}

/**
 * The Bing site for a Search Console property, matched by host (and port): sc-domain:example.com,
 * https://example.com/ and https://www.example.com/ all match "example.com", and shop.example.com (or
 * example.com:8080) is a different site. Verified sites come first; an unverified one alone is
 * "not_verified". A folder site (http://example.com/blog/) never stands in for the whole site when a
 * root site exists; when it's all Bing has, it matches with `partial: true`, and the message says so.
 */
export function matchBingSite(property: string | null, sites: BingSiteInfo[]): BingMatch {
  if (!property) return { site: null, reason: "no_property", message: "No Search Console property is picked." };
  const shape = propertyShape(property);
  if (shape !== "domain" && shape !== "url-prefix") {
    return { site: null, reason: "not_a_website", message: `${property} isn't a website, so Bing has nothing for it.` };
  }
  const want = siteHostPort(property);
  const name = want ?? propertyDisplayName(property);
  const found = sites.filter((s) => siteHostPort(s.url) === want);
  if (!want || !found.length) {
    return {
      site: null,
      reason: "not_in_bing",
      message: `${name} isn't one of the sites in your Bing Webmaster Tools account. Add it there (you can import your sites from Search Console).`,
    };
  }
  const verified = found.filter((s) => s.verified).sort((a, b) => better(property, a, b));
  if (!verified.length) {
    return { site: null, reason: "not_verified", message: `${name} is in Bing Webmaster Tools but isn't verified yet, so Bing won't share its data.` };
  }
  const site = verified[0].url;
  if (!bingSiteCovers(site, property)) {
    return { site, reason: "matched", partial: true, message: `${siteName(site)} matches the property you picked, but Bing has only ${sitePath(site)} of this site` };
  }
  return { site, reason: "matched", message: `${siteName(site)} matches the property you picked` };
}

/* ── windows ─────────────────────────────────────────────────────────────── */

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * The Search Console dataset's two 28-day windows as of `at` (lib/gsc/service datasetWindows, which
 * a test keeps equal to this): the current one ends 3 days back, the previous one is the 28 days
 * before it. Bing's numbers are cut to the same windows, so the two engines always compare like for like.
 */
export function searchWindows(at: Date): { cur: DateWindow; prev: DateWindow } {
  const curEnd = new Date(at);
  curEnd.setUTCDate(curEnd.getUTCDate() - 3);
  const curStart = new Date(curEnd);
  curStart.setUTCDate(curEnd.getUTCDate() - 27);
  const prevEnd = new Date(curStart);
  prevEnd.setUTCDate(curStart.getUTCDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setUTCDate(prevEnd.getUTCDate() - 27);
  return { cur: { startDate: ymd(curStart), endDate: ymd(curEnd) }, prev: { startDate: ymd(prevStart), endDate: ymd(prevEnd) } };
}

export const inWindow = (date: string, w: DateWindow): boolean => date >= w.startDate && date <= w.endDate;

/** The weekly bucket dates that fall inside a window, oldest first, each once. */
export function weeksIn(dates: Iterable<string>, w: DateWindow): string[] {
  return [...new Set([...dates].filter((d) => inWindow(d, w)))].sort();
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-29" → "29 Nov". */
export const shortDate = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""}`;

/** "Bing: 4 weeks to 29 Nov" (the newest week's date), or what's missing. */
export function bingWindowLabel(weeks: string[]): string {
  if (!weeks.length) return "Bing: no weekly data in this period";
  return `Bing: ${weeks.length} ${weeks.length === 1 ? "week" : "weeks"} to ${shortDate(weeks[weeks.length - 1])}`;
}

/** "Google: 28 days to 2 Dec". */
export const googleWindowLabel = (w: DateWindow): string => `Google: 28 days to ${shortDate(w.endDate)}`;

/* ── crawl issues ────────────────────────────────────────────────────────── */

/** UrlWithCrawlIssues.Issues is a set of these flags. */
export const CRAWL_ISSUE_FLAGS: [bit: number, words: string][] = [
  [1, "Moved permanently (301)"],
  [2, "Moved temporarily (302)"],
  [4, "Not found or refused (4xx)"],
  [8, "Server error (5xx)"],
  [16, "Blocked by robots.txt"],
  [32, "Contains malware"],
  [64, "Important page blocked by robots.txt"],
  [128, "DNS errors"],
  [256, "Timed out"],
];

/** The flags in words; a bit Bing adds later shows as "Other issue (512)". 0 is no words. */
export function decodeIssues(flags: number): string[] {
  if (!Number.isFinite(flags) || flags <= 0) return [];
  const out: string[] = [];
  let rest = Math.floor(flags);
  for (const [bit, words] of CRAWL_ISSUE_FLAGS) {
    if (rest & bit) {
      out.push(words);
      rest &= ~bit;
    }
  }
  for (let bit = 512; rest > 0 && bit <= 2 ** 30; bit *= 2) {
    if (rest & bit) {
      out.push(`Other issue (${bit})`);
      rest &= ~bit;
    }
  }
  return out;
}
