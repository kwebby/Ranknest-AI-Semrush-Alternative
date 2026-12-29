/**
 * The app services the "jobsx" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process: POST /api/kb/sync (kbPropertyFor +
 * startKbSync) and GET /api/kb (getKbStats, dbReady, embeddingsConfigured); POST
 * /api/internal-links/job (startAnalysis); GET/POST /api/llms/saved (listLlmsSaved, setLlmsSchedule
 * + ensureLlmsScheduler). A saved llms.txt re-sync runs through startLlmsJob, already in the table:
 * it is the route's own generateLlmsDoc + saveLlmsDoc with progress, so job_wait can follow it.
 *
 * Server-only.
 */

import { embeddingsConfigured } from "@/lib/ai/embeddings";
import { dbReady } from "@/lib/db/pg";
import { findRunningAnalysis, startAnalysis } from "@/lib/internal-links/jobs";
import { latestKbSyncJob, startKbSync } from "@/lib/kb/jobs";
import { isNotSiteKb, kbPropertyFor } from "@/lib/kb/property";
import { getKbStats } from "@/lib/kb/store";
import { ensureLlmsScheduler } from "@/lib/llms/scheduler";
import { listLlmsSaved, setLlmsSchedule } from "@/lib/llms/store";

export const JOBSX_SERVICES = {
  // the knowledge base
  /** The index a request may act on: a connected property or an existing index, never a Brain or an X profile. */
  kbPropertyFor,
  kbIsNotSiteKb: isNotSiteKb,
  kbStartSync: startKbSync,
  /** The newest sync of a property this app session knows, running or finished. */
  kbLatestSync: latestKbSyncJob,
  kbStats: getKbStats,
  kbDbReady: dbReady,
  /** An OpenAI or OpenRouter key is set: without one a sync embeds (and indexes) nothing. */
  embeddingsConfigured,

  // internal links
  ilStartAnalysis: startAnalysis,
  ilFindRunning: findRunningAnalysis,

  // saved llms.txt files
  llmsListSaved: listLlmsSaved,
  llmsSetSchedule: setLlmsSchedule,
  /** Arm the daily refresh in this server process, as the route does after turning one on. */
  llmsEnsureScheduler: ensureLlmsScheduler,
};
