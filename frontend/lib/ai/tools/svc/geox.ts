/**
 * The app services the "geox" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process:
 *
 *  - AI Visibility's Compare tab: POST /api/geo/ai-visibility/compare (aiVisibilityCompare), plus the
 *    llm_mentions search behind its Prompts tab (mentionsSearch), which chat runs once per competitor
 *    to find the prompts where a competitor appears and the user does not.
 *  - AI Responses: POST /api/geo/ai-responses (llmResponse, one assistant per call) and the model
 *    picker's GET /api/geo/ai-responses/models (the same 10-minute cache, so chat and the page share
 *    one list and one DataForSEO reference call).
 *  - Brand Performance: POST /api/geo/brand-performance/job (startBrandPerfJob) and its status poll
 *    (getBrandPerfJob). The page's own checks decide whether anything has to be paid for: the same
 *    analysis that's running or isn't saved yet (joinableBrandPerfJob, waitingBrandReports), and this
 *    Brain's saved reports. They throw when they can't tell, which never means there are none.
 *
 * Server-only.
 */

import { llmModels, llmResponse, type LlmModel } from "@/lib/dataforseo/llm";
import { fallbackModels, type ProviderId } from "@/lib/geo/ai-responses";
import { aiVisibilityCompare } from "@/lib/geo/aivis";
import { finishedRuns, getBrandPerfJob, joinableBrandPerfJob, startBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { savedReports, savedReportsOfSite } from "@/lib/geo/brandperf-saved";
import { waitingIn } from "@/lib/geo/brandperf-unsaved";
import { mentionsSearch } from "@/lib/geo/llm-mentions";

/** The models route's cache (app/api/geo/ai-responses/models): same globalThis slot, same 10 minutes. */
const modelCache = (): Map<string, { at: number; models: LlmModel[] }> => {
  const g = globalThis as typeof globalThis & { __llmModelCache?: Map<string, { at: number; models: LlmModel[] }> };
  return (g.__llmModelCache ??= new Map());
};
const MODELS_TTL_MS = 600_000;

/**
 * The provider's models as the page's picker lists them (its first one is the page's default), and
 * whether the list is the built-in fallback because DataForSEO's own could not be read — then a
 * model the user names cannot be checked against it. A GET reference call: never billed.
 */
async function aiResponseModels(provider: ProviderId): Promise<{ models: LlmModel[]; fallback: boolean }> {
  const cached = modelCache().get(provider);
  if (cached && Date.now() - cached.at < MODELS_TTL_MS) return { models: cached.models, fallback: false };
  try {
    const models = await llmModels(provider);
    if (!models.length) return { models: fallbackModels(provider), fallback: true };
    modelCache().set(provider, { at: Date.now(), models });
    return { models, fallback: false };
  } catch {
    return { models: fallbackModels(provider), fallback: true };
  }
}

export const GEOX_SERVICES = {
  // AI Visibility compare (one cross-brand call) and the per-competitor prompt search
  aiVisibilityCompare,
  aiMentionsSearch: mentionsSearch,

  // AI Responses: one DataForSEO LLM-responses call per assistant, and the picker's model list
  llmResponse,
  aiResponseModels,
  /**
   * How long chat waits for one assistant. The page's route allows 180 s and DataForSEO's own
   * timeout is 120 s, so a web-searching model that answers at all answers inside this.
   */
  aiResponseTimeoutMs: 150_000,

  // Brand Performance: the background job the page starts, and its poll
  startBrandPerfJob,
  getBrandPerfJob,
  joinableBrandPerfJob,
  finishedBrandPerfRuns: finishedRuns,
  savedBrandReports: savedReports,
  savedBrandReportsOfSite: savedReportsOfSite,
  waitingBrandReports: waitingIn,
};
