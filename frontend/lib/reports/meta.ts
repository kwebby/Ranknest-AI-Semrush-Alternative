import type { ReportType } from "@/lib/gsc/types";
import type { ReportMeta } from "./types";

/**
 * Re-exported so a screen can pull its report copy and its number formatting from
 * one place.
 */
export { REPORT_TYPES, compactNumber, formatNumber } from "@/lib/gsc/core";

/**
 * The copy shown on every report: the /reports card titles + taglines, and the
 * "Criteria:" strip at the top of each report page.
 *
 * Also holds the brand-token helpers behind the "Hide branded keywords" toggle:
 * a keyword counts as branded when it contains a word from the property's own
 * host, which is why generic host words (www/blog/com/…) are dropped — otherwise
 * every keyword on a .com would look branded.
 */

/** The search reports, and Google vs Bing (/reports/search-engines), which compares the two engines. */
export type ReportMetaKey = ReportType | "search-engines";

export const REPORT_META: Record<ReportMetaKey, ReportMeta> = {
  strikers: {
    title: "The Strikers",
    tagline: "Keywords ranking #2–5 that are within reach of position #1",
    criteria:
      "Position #1 earns ~28% CTR vs ~15% for position #2 — nearly double the clicks. These are your fastest wins.",
  },
  "get-more-clicks": {
    title: "Get More Clicks",
    tagline: "Pages that could attract more clicks from search results",
    criteria:
      "Queries ranking in positions 6–10. Small CTR improvements on these compound quickly.",
  },
  "search-trends": {
    title: "Search Trends",
    tagline: "Queries with significant changes in the last 28 days",
    criteria:
      "Compares the trailing 28 days against the prior 28 days to surface momentum — both decay and growth.",
  },
  cannibalization: {
    title: "Keyword Cannibalization",
    tagline: "Multiple pages splitting clicks for the same keyword",
    criteria:
      "Consolidating competing pages combines their authority and can multiply traffic.",
  },
  "rank-higher": {
    title: "Rank Higher",
    tagline: "High-volume searches where you're ranking on page 2+",
    criteria:
      "Big impression counts stuck on position 11+. Small content improvements can yield large traffic gains.",
  },
  "search-engines": {
    title: "Google vs Bing",
    tagline: "Clicks, positions and pages on each search engine, side by side",
    criteria:
      "Google Search Console and Bing Webmaster Tools for the same 28 days: each engine's share, where they rank you differently, and what only one of them shows.",
  },
};

const GENERIC_HOST_WORDS = new Set([
  "www",
  "app",
  "blog",
  "shop",
  "store",
  "com",
  "net",
  "org",
  "io",
  "co",
  "ai",
  "dev",
]);

/** Brand words derived from a property display name or URL. */
export function brandTokens(displayName: string): string[] {
  const host = String(displayName ?? "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];

  return host
    .split(".")
    .flatMap((part) => part.split(/[^a-z0-9]+/))
    .filter((part) => part.length >= 3 && !GENERIC_HOST_WORDS.has(part));
}

export function matchesBrand(value: string, tokens: string[]): boolean {
  if (!tokens.length) return false;
  const text = String(value ?? "").toLowerCase();
  return tokens.some((token) => text.includes(token));
}
