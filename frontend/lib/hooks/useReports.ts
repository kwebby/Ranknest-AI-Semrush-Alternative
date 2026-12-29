"use client";

import type { Property } from "@/components/providers/PropertyProvider";
import { useSiteQuery } from "@/lib/hooks/useSiteQuery";
import type { Problem } from "@/lib/gsc/ask";
import type { ReportsOverview, ReportType, StoredReport } from "@/lib/gsc/types";
import { ENGINE_PARAM, type Engine } from "@/lib/search/engine";
import type { EngineReport, EngineReportsOverview } from "@/lib/search/types";

/**
 * The Search Console fetch hooks every report screen shares, built on useSiteQuery: what they return
 * is always the selected site's, and an error is never empty data.
 *
 * `refresh()` re-runs with `force=1` (server-side cache bypass) and flips `refreshing` instead of
 * `loading`, so the current data stays on screen.
 */

export interface ReportState {
  record: StoredReport | null;
  /** Bing or Both: the same record, with each row's Google and Bing parts. null for Google. */
  engineRecord: EngineReport | null;
  /** Why it couldn't be loaded, or (with a `record`) updated. */
  problem: Problem | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => void;
  retry: () => void;
  property: Property | null;
  connected: boolean;
}

const REPORT_FAILED = "We couldn't fetch Search Console data for this property. Try Run report now, or reconnect on the Properties page.";

/** "&engine=bing" for Bing and Both. Google asks exactly as it always has, with no parameter. */
export const engineQuery = (engine: Engine): string => (engine === "google" ? "" : `&${ENGINE_PARAM}=${engine}`);

const BING_FAILED = "We couldn't fetch Bing Webmaster Tools data for this property. Try Run report now, or check the Bing key in Settings → API keys.";

/**
 * One report (strikers, cannibalization, …) for the selected property. `engine` "bing" and "both" ask
 * for the same report on Bing's data or on Google + Bing; Google's request is unchanged.
 */
export function useReport(type: ReportType, engine: Engine = "google"): ReportState {
  const { data: record, ...rest } = useSiteQuery<StoredReport>(
    (site) => `/api/gsc/reports?property=${encodeURIComponent(site)}&type=${type}${engineQuery(engine)}`,
    engine === "bing" ? BING_FAILED : REPORT_FAILED,
  );
  const engineRecord = engine !== "google" && record && "split" in record ? (record as EngineReport) : null;
  return { record, engineRecord, ...rest };
}

/** Every report's summary line at once — what the /reports cards show. Bing and Both as useReport. */
export function useReportsIndex(engine: Engine = "google") {
  return useSiteQuery<ReportsOverview | EngineReportsOverview>(
    (site) => `/api/gsc/reports?property=${encodeURIComponent(site)}${engineQuery(engine)}`,
    engine === "bing" ? "Bing's report summaries couldn't be loaded." : "Your reports' summaries couldn't be loaded.",
  );
}

/** "just now" / "12 min ago" / "3 hrs ago" / "2 days ago". */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}
