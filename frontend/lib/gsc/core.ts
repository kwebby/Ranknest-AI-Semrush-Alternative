/**
 * Small pure helpers shared by every Search Console code path: the report catalogue,
 * the CTR-by-position curve the opportunity reports are built on, number formatting
 * and property-URL normalisation.
 *
 * No I/O, no secrets — deliberately importable from client components too (the
 * report pages format numbers with the same helpers the server used).
 */

import type { ReportType } from "./types";

/** Every report the app can build, in the order the UI lists them. */
export const REPORT_TYPES: ReportType[] = [
  "strikers",
  "get-more-clicks",
  "search-trends",
  "cannibalization",
  "rank-higher",
];

/**
 * FNV-1a. Used only to turn a siteUrl into a short, filesystem-safe key for the
 * on-disk report cache — never for security.
 */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Organic CTR by average position (industry-average curve). Positions past 20 decay
 * linearly. This is what turns "you rank #4" into "you'd earn N more clicks at #1".
 */
const CTR_CURVE: Record<number, number> = {
  1: 0.281,
  2: 0.157,
  3: 0.11,
  4: 0.08,
  5: 0.062,
  6: 0.048,
  7: 0.04,
  8: 0.033,
  9: 0.028,
  10: 0.025,
  11: 0.019,
  12: 0.016,
  13: 0.0145,
  14: 0.013,
  15: 0.0122,
  16: 0.0114,
  17: 0.0105,
  18: 0.0098,
  19: 0.0092,
  20: 0.0086,
};

/** Expected CTR for a (possibly fractional) average position. */
export function expectedCtr(position: number): number {
  if (position <= 1) return CTR_CURVE[1];
  if (position >= 20) return Math.max(0.004, CTR_CURVE[20] - (position - 20) * 0.0002);
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  if (lo === hi) return CTR_CURVE[lo];
  const t = position - lo;
  return CTR_CURVE[lo] * (1 - t) + CTR_CURVE[hi] * t;
}

/** 12345.6 → "12,346" */
export function formatNumber(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** 12345 → "12k", 1234 → "1.2k", 42 → "42" */
export function compactNumber(value: number): string {
  return value >= 1000 ? (value / 1000).toFixed(value >= 10000 ? 0 : 1) + "k" : String(Math.round(value));
}

/** Percentage change from `before` to `after`. 0 → non-zero counts as +100%, 0 → 0 as flat. */
export function pctChange(before: number, after: number): number {
  if (before === 0) return after !== 0 ? 100 : 0;
  return ((after - before) / before) * 100;
}

/** "sc-domain:example.com" → "https://example.com/"; always trailing-slashed. */
export function propertyBaseUrl(siteUrl: string): string {
  return siteUrl.startsWith("sc-domain:")
    ? `https://${siteUrl.slice(10)}/`
    : siteUrl.endsWith("/")
      ? siteUrl
      : siteUrl + "/";
}

/** The bare host we show in the property picker. */
export function propertyDisplayName(siteUrl: string): string {
  if (siteUrl.startsWith("sc-domain:")) return siteUrl.slice(10);
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}

/**
 * What KIND of Search Console property a siteUrl names.
 *
 * sites.list returns only `{ siteUrl, permissionLevel }` — there is no type field —
 * so the shape has to be read off the string. Until 2026 that was a binary question
 * (sc-domain: or not), but Search Console now hands out property kinds we cannot
 * crawl or attribute to a website:
 *
 *   - `android-app://com.example` — Android app properties, which have existed for
 *     years and which the old "not sc-domain: → URL prefix" rule silently mislabelled.
 *   - platform properties for Instagram / TikTok / X / YouTube, global since
 *     2026-07-29. Their siteUrl shape is NOT documented anywhere in the Search Console
 *     API reference, so we deliberately do not guess a prefix (there is no such thing
 *     as "sc-platform:" — that string appears in zero Google documents). Anything we
 *     cannot positively identify falls to "other", which is the safe bucket.
 *
 * The point of this function is not labelling — it is deciding what we are allowed to
 * DO with a property. See `isCrawlable`.
 */
export type PropertyShape = "domain" | "url-prefix" | "android-app" | "other";

export function propertyShape(siteUrl: string): PropertyShape {
  const value = siteUrl.trim();
  if (value.startsWith("sc-domain:")) return value.length > "sc-domain:".length ? "domain" : "other";
  if (/^android-app:\/\//i.test(value)) return "android-app";
  if (/^https?:\/\//i.test(value)) {
    try {
      return new URL(value).host ? "url-prefix" : "other";
    } catch {
      return "other";
    }
  }
  return "other";
}

/**
 * Whether this property maps to a website we may fetch over HTTP.
 *
 * Everything that crawls — the knowledge base, the site audit, brand extraction — must
 * gate on this. Guessing an origin for a shape we do not understand is how you end up
 * indexing instagram.com into a user's own knowledge base.
 */
export function isCrawlable(siteUrl: string): boolean {
  const shape = propertyShape(siteUrl);
  return shape === "domain" || shape === "url-prefix";
}
