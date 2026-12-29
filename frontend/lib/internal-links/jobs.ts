/**
 * In-memory job runner for internal-link analyses.
 *
 * An analysis crawls the whole site and takes minutes, far longer than a request can
 * live, so POST /api/internal-links/job kicks one off and returns an id that
 * GET /api/internal-links/status polls. The result is also written to `il_runs` so it
 * survives a restart — the map here is just the fast path for the polling client.
 *
 * A job is only "done" once that save has ended, so whoever follows it knows exactly which
 * saved run is its own (`runId`). Never look for "the newest run of this site" instead: the
 * save may have failed, or another crawl of the same site may have ended in between.
 *
 * The registry hangs off globalThis so it survives Next's dev hot-reload (a module
 * re-evaluation would otherwise orphan every running job's id).
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { ilinksFromMap, recordInternalLinks } from "@/lib/brain/activity";
import type { IlBuiltMap } from "./build";
import { analyzeInternalLinks } from "./service";
import { saveRun } from "./store";
import type { IlSource } from "./types";

/**
 * Whether a finished map is in `il_runs`:
 *   "yes"      it is, as `runId`
 *   "no"       it isn't: the save failed, or there's no database. It's gone after a restart
 *   "unknown"  the save hasn't ended, and it still may
 */
export type IlSaved = "yes" | "no" | "unknown";

export interface IlJob {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  property: string;
  /** Where its URL list came from, so a run joined from AI chat can say which one it is. */
  source?: IlSource;
  startedAt: number;
  finishedAt?: number;
  map?: IlBuiltMap;
  /** The run the map was saved as. */
  runId?: string | null;
  saved?: IlSaved;
  error?: string;
}

/** Keep this many jobs; the rest are dropped newest-activity-last. */
const MAX_JOBS = 20;

/**
 * How long a finished crawl waits for its save. The database does one thing at a time, so a save can
 * wait its turn, and one under way when the database closes may never end. Its map has to show anyway.
 */
export const SAVE_LIMIT_MS = 20_000;

const globalStore = globalThis as typeof globalThis & { __seofyIlJobs?: Map<string, IlJob> };

function jobs(): Map<string, IlJob> {
  if (!globalStore.__seofyIlJobs) globalStore.__seofyIlJobs = new Map();
  return globalStore.__seofyIlJobs;
}

/**
 * Saves a finished map. This ends when the save does, or after SAVE_LIMIT_MS with `saved` "unknown". A
 * save that takes longer carries on, and still updates the job. It never fails the crawl.
 */
function save(job: IlJob, source: IlSource, map: IlBuiltMap): Promise<void> {
  const { property } = job;
  Object.assign(job, { phase: "Saving", done: 0, total: 0, saved: "unknown" } satisfies Partial<IlJob>);
  const saving = saveRun(property, source, map)
    .catch((err: Error) => {
      console.error("[internal-links] couldn't save the crawl:", String(err?.message ?? err).slice(0, 200));
      return null;
    })
    .then((runId) => {
      Object.assign(job, { runId, saved: runId ? "yes" : "no" } satisfies Partial<IlJob>);
      return runId;
    });
  // The map then lands in its property's Brain (counts and page addresses only), keyed by
  // the saved run so the activity backfill never counts it a second time.
  void saving.then((runId) => recordInternalLinks({ property, source, runId, ...ilinksFromMap(map) })).catch(() => undefined);
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, SAVE_LIMIT_MS);
    void saving.then(() => {
      clearTimeout(limit);
      resolve();
    });
  });
}

/**
 * Start an analysis and return its id immediately. The promise is deliberately not
 * awaited — progress lands on the mutable job record the poller reads.
 */
export function startAnalysis(property: string, source: IlSource = "gsc"): string {
  const id = randomUUID();
  const job: IlJob = {
    id,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 0,
    property,
    source,
    startedAt: Date.now(),
  };
  jobs().set(id, job);

  for (const stale of [...jobs().values()]
    .sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt))
    .slice(MAX_JOBS)) {
    jobs().delete(stale.id);
  }

  void analyzeInternalLinks(property, source, (progress) => {
    job.phase = progress.phase;
    job.done = progress.done;
    job.total = progress.total;
  })
    .then(async (map) => {
      job.map = map;
      // History is a nice-to-have: a db failure must not turn a good run into an error.
      await save(job, source, map);
      job.status = "done";
      job.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message || "Analysis failed";
      job.finishedAt = Date.now();
    });

  return id;
}

export function getJob(id: string): IlJob | null {
  return jobs().get(id) ?? null;
}

/**
 * The analysis still running for `property`, if any — AI chat joins it rather than crawling the
 * same site twice at once (both would save a run, and the second would only repeat the first).
 */
export function findRunningAnalysis(property: string): IlJob | null {
  for (const job of jobs().values()) if (job.property === property && job.status === "running") return job;
  return null;
}
