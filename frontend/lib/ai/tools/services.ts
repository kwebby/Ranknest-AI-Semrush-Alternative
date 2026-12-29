/**
 * The app services the chat tools call, in one table — so tests can swap any of them for a
 * stub and drive a tool end to end with no network, no AI and no credits.
 *
 * Every entry is the very function the matching page or route calls (in-process, never an HTTP
 * loopback, which would lose the chat's property and Brain); the table only adds the seam.
 * setToolServiceOverrides() is inert when NODE_ENV is "production" (a normal start), the
 * same rule as lib/ai/plans setPlanTestOverrides, so a stray call can never replace a real service.
 *
 * Server-only.
 */

import { PLANNER_SERVICES } from "./svc/planner";
import { DOCS_SERVICES } from "./svc/docs";
import { INSIGHT_SERVICES } from "./svc/insight";
import { JOBSX_SERVICES } from "./svc/jobsx";
import { XDRAFTS_SERVICES } from "./svc/xdrafts";
import { BRAND_SERVICES } from "./svc/brand";
import { FLOWEDIT_SERVICES } from "./svc/flowedit";
import { FLOWIMAGES_SERVICES } from "./svc/flowimages";
import { CREATIVE_SERVICES } from "./svc/creative";
import { GEOX_SERVICES } from "./svc/geox";
import { AIVIS_SERVICES } from "./svc/aivis";
import { FANOUT_SERVICES } from "./svc/fanout";
import { COMPETITIVE_SERVICES } from "./svc/competitive";
import { TRENDS_SERVICES } from "./svc/trends";
import { APP_SERVICES } from "./svc/app";
import { SCHEDULE_SERVICES } from "./svc/schedule";
import { CHATRUN_SERVICES } from "./svc/chatrun";
import { RESEARCH_SERVICES } from "./svc/research";
import { AUDIT_SERVICES } from "./svc/audit";
import { LOCAL_SERVICES } from "./svc/local";
import { aiConfigured } from "@/lib/ai/provider";
import { imageConfigured } from "@/lib/ai/image";
import { analyzeAudit } from "@/lib/audit/analysis";
import { attachAuditAnalysis, findRunningAuditJob, getAuditJob, startAuditJob } from "@/lib/audit/jobs";
import { auditScopesFor, getAuditRun, listAuditRuns, markAuditAnalyzed } from "@/lib/audit/runs";
import { recordFlow } from "@/lib/brain/activity";
import { renderCarouselSlide } from "@/lib/carousels/render";
import { getCarouselJob, startCarouselJob } from "@/lib/carousels/jobs";
import { getCarousel } from "@/lib/carousels/store";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { internalLinkTargets, runBrandOutline, runGenerate, runInternalLinks, runOutlineDraft, writingFormats } from "@/lib/flow/generate";
import { getFlowJob } from "@/lib/flow/jobs";
import { runResearch } from "@/lib/flow/research";
import { createFlowWithNodes, patchFlowNode } from "@/lib/flow/store";
import { promptResearch } from "@/lib/geo/prompts";
import { inspectUrls } from "@/lib/gsc/indexation-service";
import { getAnalytics } from "@/lib/gsc/service";
import { getInsightsStatus } from "@/lib/gsc/insights/service";
import { getInspectQuotaUsed } from "@/lib/gsc/store";
import { getJob as getInternalLinksJob } from "@/lib/internal-links/jobs";
import { sidecarAvailable } from "@/lib/kb/fetch";
import { getKbSyncJob } from "@/lib/kb/jobs";
import { listLibrary, registerLibraryCsv } from "@/lib/library/store";
import { getLlmsJob, startLlmsJob } from "@/lib/llms/jobs";
import { pdfAvailable } from "@/lib/pdf/print";
import { generateAuditCsvPack, generateAuditReport } from "@/lib/reports/audit/generate";
import { issueRenderToken } from "@/lib/reports/docs";
import type { XDataProvider } from "@/lib/x/data-provider";
import { sleep } from "./kit";

const REAL = {
  // what is configured (decides whether a call spends at all)
  aiConfigured,
  imageConfigured,
  hasDataForSeoCredentials,
  pdfAvailable,
  /** The X data provider (lib/x/data-provider), or null: without one nothing reads X, and nothing is spent. */
  xData: async (): Promise<XDataProvider | null> => (await import("@/lib/x/data-provider")).xData(),

  // site audits
  startAuditJob,
  getAuditJob,
  findRunningAuditJob,
  attachAuditAnalysis,
  listAuditRuns,
  getAuditRun,
  auditScopesFor,
  markAuditAnalyzed,
  analyzeAudit,
  generateAuditReport,
  generateAuditCsvPack,
  /** A fresh single-use link token for a report that was laid out but could not print. */
  issueRenderToken,
  /** Refresh the run's Brain node with its analysis, as POST /api/audit/analyze does. */
  ingestHistoryRow: async (...args: Parameters<typeof import("@/lib/brain/ingest").ingestHistoryRow>) =>
    (await import("@/lib/brain/ingest")).ingestHistoryRow(...args),

  // writing (AI Flow)
  runGenerate,
  // write_content's approved steps: outline, draft, internal links, and the draft document updated in place
  writingFormats,
  runBrandOutline,
  runOutlineDraft,
  internalLinkTargets,
  runInternalLinks,
  patchFlowNode,
  /** The crawl4ai sidecar is running (research reads pages with it), for the tool's own note. */
  sidecarAvailable,
  runResearch,
  createFlowWithNodes,
  recordFlow,
  getFlowJob,

  // carousels
  startCarouselJob,
  getCarouselJob,
  getCarousel,
  renderCarouselSlide,
  // create_carousel's setup card, script approval and LinkedIn PDF (imported when called)
  /** The user's own saved templates ("u-…"). */
  listCarouselTemplates: async () => (await import("@/lib/carousels/templates-store")).listTemplates(),
  updateCarousel: async (...args: Parameters<typeof import("@/lib/carousels/store").updateCarousel>) =>
    (await import("@/lib/carousels/store")).updateCarousel(...args),
  reviseCarouselSlides: async (...args: Parameters<typeof import("@/lib/carousels/script").reviseSlides>) =>
    (await import("@/lib/carousels/script")).reviseSlides(...args),
  resolveCarouselBrand: async (...args: Parameters<typeof import("@/lib/carousels/jobs").resolveBrand>) =>
    (await import("@/lib/carousels/jobs")).resolveBrand(...args),
  exportCarouselPdf: async (...args: Parameters<typeof import("@/lib/carousels/pdf").exportCarouselPdf>) =>
    (await import("@/lib/carousels/pdf")).exportCarouselPdf(...args),

  // Brand Voices: the brand picker on create_carousel and create_thumbnail
  listBrains: async () => (await import("@/lib/brand/store")).listBrains(),
  getBrain: async (property: string) => (await import("@/lib/brand/store")).getBrain(property),

  // Thumb AI (create_thumbnail): the store and the renderer POST /api/thumbs/generate uses
  listThumbTemplates: async () => (await import("@/lib/thumbs/templates-store")).listThumbTemplates(),
  saveThumbProject: async (...args: Parameters<typeof import("@/lib/thumbs/projects-store").saveProject>) =>
    (await import("@/lib/thumbs/projects-store")).saveProject(...args),
  claimThumbProjectProperty: async (...args: Parameters<typeof import("@/lib/thumbs/projects-store").claimProjectProperty>) =>
    (await import("@/lib/thumbs/projects-store")).claimProjectProperty(...args),
  getThumbProject: async (id: string) => (await import("@/lib/thumbs/projects-store")).getProject(id),
  addThumbVariants: async (...args: Parameters<typeof import("@/lib/thumbs/projects-store").addVariants>) =>
    (await import("@/lib/thumbs/projects-store")).addVariants(...args),
  setThumbProjectStatus: async (...args: Parameters<typeof import("@/lib/thumbs/projects-store").setProjectStatus>) =>
    (await import("@/lib/thumbs/projects-store")).setProjectStatus(...args),
  renderThumbVariants: async (...args: Parameters<typeof import("@/lib/thumbs/generate").renderVariants>) =>
    (await import("@/lib/thumbs/generate")).renderVariants(...args),
  recordThumb: async (...args: Parameters<typeof import("@/lib/brain/activity").recordThumb>) =>
    (await import("@/lib/brain/activity")).recordThumb(...args),
  /** The image models and which provider keys are set (OpenRouter's list is cached for a day). */
  listImageModels: async (...args: Parameters<typeof import("@/lib/ai/image-models").listImageModels>) =>
    (await import("@/lib/ai/image-models")).listImageModels(...args),

  // llms.txt
  startLlmsJob,
  getLlmsJob,

  // AI prompt research (DataForSEO lookups plus one completion on the user's AI model)
  promptResearch,

  // other jobs job_wait can follow
  getKbSyncJob,
  getInternalLinksJob,

  // the Library
  registerLibraryCsv,
  listLibrary,

  // Search Console
  getAnalytics,
  inspectUrls,
  getInspectQuotaUsed,
  /**
   * The dashboard's stored insight cards — read-only (never starts a recompute, which spends) and
   * refused for a property outside the Brain passed as `scope`.
   */
  readInsights: getInsightsStatus,

  // time, so waits can be tested without waiting
  sleep,
  now: (): number => Date.now(),
  /** How often a wait looks at its job. */
  pollMs: 2000,

  // Tool families (./svc/<family>.ts)
  ...PLANNER_SERVICES,
  ...DOCS_SERVICES,
  ...INSIGHT_SERVICES,
  ...JOBSX_SERVICES,
  ...XDRAFTS_SERVICES,
  ...BRAND_SERVICES,
  ...FLOWEDIT_SERVICES,
  ...FLOWIMAGES_SERVICES,
  ...CREATIVE_SERVICES,
  ...GEOX_SERVICES,
  // AI Visibility tracking (keywords × AI platforms, queued)
  ...AIVIS_SERVICES,
  // Query Fan-Out
  ...FANOUT_SERVICES,
  ...COMPETITIVE_SERVICES,
  ...TRENDS_SERVICES,
  ...APP_SERVICES,
  ...SCHEDULE_SERVICES,
  ...CHATRUN_SERVICES,
  // the research and Search Console read tools in ./registry
  ...RESEARCH_SERVICES,
  // the site-audit additions: saved per-site settings, the snippet writer, report branding
  ...AUDIT_SERVICES,
  // Local business: its store, the pages' pure sums, and its paid routes in-process
  ...LOCAL_SERVICES,
};

export type ToolServices = typeof REAL;

/** On globalThis: Next route bundles can each hold their own copy of this module. */
const TEST_KEY = Symbol.for("ranknest.ai.tools.serviceOverrides");
type TestSlot = { [TEST_KEY]?: Partial<ToolServices> | null };

const testHookAllowed = () => process.env.NODE_ENV !== "production";

/** Replace some services for tests. `null` restores the real ones. */
export function setToolServiceOverrides(overrides: Partial<ToolServices> | null): void {
  if (!testHookAllowed()) throw new Error("setToolServiceOverrides is not available in production");
  (globalThis as TestSlot)[TEST_KEY] = overrides;
}

/** The services a tool calls: the real ones, with any test overrides on top. */
export function services(): ToolServices {
  const overrides = testHookAllowed() ? (globalThis as TestSlot)[TEST_KEY] : null;
  return overrides ? { ...REAL, ...overrides } : REAL;
}
