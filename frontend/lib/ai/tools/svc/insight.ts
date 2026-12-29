/**
 * The app services the "insight" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process.
 *
 *  - Google Analytics: buildGaReport (GET /api/ga/report, the AI / Social / Referral traffic pages)
 *    and buildOverview (GET /api/overview, the traffic tiles on /reports and Performance), plus the
 *    route's Brain hook recordGaReport.
 *  - Indexation: recommendUrl (POST /api/gsc/indexation/recommend, the "Why?" button) and the
 *    route's recordRecommendation; the page list it diagnoses from, read the way recommendUrl reads
 *    it (the saved report, built when there is none).
 *  - Search Console: syncProperty (POST /api/gsc/sync, the Refresh button), the stored dataset it
 *    replaces, and getHourlyTraffic (GET /api/gsc/hourly, the hourly panel on Performance).
 *
 * Server-only.
 */

import { recordGaReport, recordRecommendation } from "@/lib/brain/activity";
import { buildGaReport } from "@/lib/ga/report";
import { getHourlyTraffic } from "@/lib/gsc/hourly";
import { getIndexation, recommendUrl } from "@/lib/gsc/indexation-service";
import { syncProperty } from "@/lib/gsc/service";
import { readDataset, readIndexation } from "@/lib/gsc/store";
import type { IndexationReport } from "@/lib/gsc/types";
import { buildOverview } from "@/lib/overview/build";

export const INSIGHT_SERVICES = {
  // Google Analytics 4 (ga_traffic)
  buildGaReport,
  buildOverview,
  recordGaReport,

  // why a page is not indexed (indexation_diagnose)
  /**
   * The property's page list as recommendUrl reads it: the saved report, or a fresh one when none
   * is saved yet — so a page the tool finds here is a page recommendUrl will find too.
   */
  indexationPages: async (siteUrl: string): Promise<IndexationReport> => (await readIndexation(siteUrl)) ?? getIndexation(siteUrl),
  recommendUrl,
  recordRecommendation,

  // Search Console sync and hourly traffic (gsc_refresh, gsc_hourly)
  readGscDataset: readDataset,
  syncProperty,
  getHourlyTraffic,
};
