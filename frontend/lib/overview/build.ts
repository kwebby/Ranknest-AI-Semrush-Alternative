/**
 * The dashboard "Overview": Search Console and Google Analytics for one property,
 * side by side, in a single payload.
 *
 * The two sources fail independently — a user can have GSC connected but no GA4
 * property, or the Analytics API turned off — so the GSC half is `.catch(() => null)`
 * and the GA half returns its own typed `{ ok: false, reason }`. The overview itself
 * therefore always succeeds; the UI decides what to hide.
 *
 * Server-only.
 */

import { getAnalytics } from "@/lib/gsc/service";
import { propertyDisplayName } from "@/lib/gsc/core";
import { buildGaReport, type GaReport } from "@/lib/ga/report";
import type { RangeKey } from "@/lib/gsc/types";
// Channel names matched exactly, and AI as the AI Traffic report counts it (./buckets.ts).
import { bucketChannels, type TrafficBuckets } from "./buckets";

export type { TrafficBuckets };

export type SearchSummary = {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  deltaClicks: number;
  deltaImpressions: number;
};

export type Overview = {
  range: RangeKey;
  generatedAt: string;
  property: { siteUrl: string; displayName: string };
  /** null when Search Console isn't connected or its report failed. */
  search: SearchSummary | null;
  ga: GaReport;
  /** null whenever the GA report isn't ok. */
  buckets: TrafficBuckets | null;
  totalDelta: number | null;
};

export async function buildOverview(
  siteUrl: string,
  range: RangeKey,
  opts: { force?: boolean } = {},
): Promise<Overview> {
  const [search, ga] = await Promise.all([
    getAnalytics(siteUrl, range, opts).catch(() => null),
    buildGaReport(siteUrl, range, opts),
  ]);

  return {
    range,
    generatedAt: new Date().toISOString(),
    property: { siteUrl, displayName: propertyDisplayName(siteUrl) },
    search: search
      ? {
          clicks: search.totals.clicks,
          impressions: search.totals.impressions,
          ctr: search.totals.ctr,
          position: search.totals.position,
          deltaClicks: search.delta.clicks,
          deltaImpressions: search.delta.impressions,
        }
      : null,
    ga,
    // ai counts what the AI Traffic report counts; it no longer holds Paid Search or Affiliates.
    buckets: ga.ok ? bucketChannels(ga.channels, ga.ai ?? []) : null,
    totalDelta: ga.ok ? ga.delta.sessions : null,
  };
}
