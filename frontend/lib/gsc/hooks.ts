"use client";

import { useSiteQuery } from "@/lib/hooks/useSiteQuery";

/**
 * The dashboard's Search Console hook, built on useSiteQuery (what it returns is always the selected
 * site's, and an error is never empty data), plus the relative-time formatter used on "last
 * refreshed" labels. The reports' hooks are in lib/hooks/useReports.
 *
 * `refresh()` re-requests with `force=1`, which makes the API bypass the saved report and re-pull
 * from Google.
 */

/** Headline clicks / impressions / CTR / position for the selected property. */
export function useGscMetrics<T extends object>() {
  return useSiteQuery<T>(
    (site) => `/api/gsc/metrics?property=${encodeURIComponent(site)}`,
    "We couldn't fetch Search Console data for this property. Try Refresh, or pick another property at the top of the sidebar.",
  );
}

/** "just now" / "12 min ago" / "3 hrs ago" / "2 days ago" — never an absolute date. */
export function timeAgo(iso?: string | null): string {
  if (!iso) return "never";
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}
