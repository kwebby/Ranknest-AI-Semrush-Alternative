/**
 * The app services the "aivis" tools call — spread into the one services() table (../services.ts) so
 * tests stub them like every other service. Each is the very function the AI Visibility pages' routes
 * call (app/api/geo/ai-visibility/track/*), in-process.
 *
 * Server-only.
 */

import { mentionHeadline } from "@/lib/geo/mentions/headline";
import { syncLocal } from "@/lib/geo/mentions/local";
import { mentionsTable } from "@/lib/geo/visibility/findings";
import { answerModels } from "@/lib/geo/visibility/models";
import { getAivisJob } from "@/lib/geo/visibility/runner";
import { estimate, refreshFromSearchConsole, setFor, startApprovedRun } from "@/lib/geo/visibility/service";
import { listRuns } from "@/lib/geo/visibility/store";
import { built, trendFor } from "@/lib/geo/visibility/views";

export const AIVIS_SERVICES = {
  /** The Brain's keyword set for a target (created on first use). */
  aivisSet: setFor,
  /** Every Search Console query of the property into the set (free). */
  aivisRefreshGsc: refreshFromSearchConsole,
  /** Both options priced (top N / all), the chosen one's card, the balance. */
  aivisEstimate: estimate,
  /** Start the approved run (re-priced on the server; refused on a price change or a short balance). */
  aivisStart: startApprovedRun,
  aivisModels: answerModels,
  /** The run's in-memory mirror job_wait follows. */
  getAivisJob,
  aivisRuns: listRuns,
  aivisBuilt: built,
  aivisTrend: trendFor,
  /** The headline mention numbers (saved report, rows fetched, the checks' finds): the Mentions tab's. */
  aivisMentions: mentionHeadline,
  /** The local mentions database, searched: the Mentions tab's table. Free. */
  aivisMentionSearch: mentionsTable,
  aivisMentionSync: syncLocal,
};
