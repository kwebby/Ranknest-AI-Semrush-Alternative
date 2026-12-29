/**
 * The app services the research and Search Console read tools in ../registry.ts call — spread into
 * the one services() table (../services.ts) so tests can stub them with setToolServiceOverrides like
 * every other service. Each entry is the very function the matching page or route calls, in-process:
 * the DataForSEO lookups (keywords, SERP, domain, backlinks, AI visibility), the five Search Console
 * reports and the headline metrics, a re-sync, the filtered explorer, indexation, the saved internal
 * links analysis, and the country/language list the research pages' pickers show.
 *
 * Server-only.
 */

import { backlinksGap, backlinksOverview } from "@/lib/backlinks/service";
import { loadLocations } from "@/lib/dataforseo/locations";
import { domainOverview, keywordGap } from "@/lib/domain/service";
import { aiVisibility } from "@/lib/geo/aivis";
import { getIndexation } from "@/lib/gsc/indexation-service";
import { getHistoryEntry, listHistory, pruneToolHistory, saveHistory } from "@/lib/history/store";
import { ensureDataset, getAnalyticsFiltered, getMetrics, getReport, syncProperty } from "@/lib/gsc/service";
import { getLatestAnalysis } from "@/lib/internal-links/store";
import { researchKeywords } from "@/lib/keywords/research";
import { analyzeSerp } from "@/lib/serp/service";
import { aiModeLive, checkAiModeLanguage } from "@/lib/serp/aimode";

export const RESEARCH_SERVICES = {
  // DataForSEO lookups (each tool asks before it spends)
  researchKeywords,
  analyzeSerp,
  domainOverview,
  keywordGap,
  aiVisibility,
  backlinksOverview,
  backlinksGap,
  /** GET /api/locations' list: countries + languages, DataForSEO's or the built-in short one. */
  listLocations: loadLocations,
  /**
   * Google AI Mode (lib/serp/aimode): the free language check every AI Mode lookup runs before its
   * card (an unsupported language is explained, never paid for), and one Live answer — AI Responses'
   * fifth answer; serp_analyzer's AI Mode goes through analyzeSerp.
   */
  checkAiModeLanguage,
  aiModeLive,

  // Search Console (free: the property's own Google API quota)
  getReport,
  getMetrics,
  /** The cached 28-day query×page snapshot getMetrics and the reports are built from. */
  gscDataset: ensureDataset,
  /** Re-fetch the property from Google and rebuild every report (the reports' "Run report now"). */
  syncProperty,
  getAnalyticsFiltered,
  getIndexation,

  // the last saved Internal Links analysis
  getLatestInternalLinks: getLatestAnalysis,

  // The pages' History (../saved): a paid lookup is filed where its page files it, and a fresh saved
  // run is read back before the confirm card so asking again costs nothing.
  saveRunHistory: saveHistory,
  pruneRunHistory: pruneToolHistory,
  listRunHistory: listHistory,
  getRunHistory: getHistoryEntry,
};
