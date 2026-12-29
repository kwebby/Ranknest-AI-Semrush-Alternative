/**
 * In-memory job store for llms.txt generation.
 *
 * Generating can take minutes (thousands of pages), far longer than one HTTP request,
 * so POST /api/llms/generate starts a job and returns an id the client polls via
 * /api/llms/status. Jobs live on globalThis, not a module-level Map, so they survive
 * Next's dev-mode module reloading; they are intentionally NOT persisted — a restart
 * loses in-flight jobs, which is the right trade for an app on one computer.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { generateLlmsDoc } from "./generate";
import { saveLlmsDoc } from "./store";
import type { LlmsJob, LlmsJobInput } from "./types";

/** How many jobs to keep before pruning finished ones, and what to prune down to. */
const MAX_JOBS = 30;
const KEEP_JOBS = 20;

const store = globalThis as typeof globalThis & {
  __seofyLlmsJobs?: Map<string, LlmsJob>;
};

function jobs(): Map<string, LlmsJob> {
  if (!store.__seofyLlmsJobs) store.__seofyLlmsJobs = new Map();
  return store.__seofyLlmsJobs;
}

/** Drop the oldest finished jobs once the map grows past MAX_JOBS. Running jobs stay. */
function prune(): void {
  const map = jobs();
  if (map.size < MAX_JOBS) return;
  for (const job of [...map.values()]
    .filter((j) => j.status !== "running")
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    .slice(0, map.size - KEEP_JOBS)) {
    map.delete(job.id);
  }
}

async function run(job: LlmsJob, input: LlmsJobInput, scope: string): Promise<void> {
  const doc = await generateLlmsDoc(input, (phase, done, total) => {
    job.phase = phase;
    job.done = done;
    job.total = total;
  });

  job.result = doc;

  // Persist it. Generation used to be entirely ephemeral, so there was nothing to list,
  // re-download or refresh. Never fail a finished generation over a storage problem.
  try {
    job.savedId = await saveLlmsDoc(doc, input, undefined, { scope });
  } catch {
    /* the doc is still returned to the client */
  }
}

/**
 * Start a generation job and return its id immediately — the work runs detached.
 *
 * `scope` is the Brain the finished doc is filed in (llmsScope), worked out by the route while
 * its request is alive; the save happens after it has ended.
 */
export function startLlmsJob(input: LlmsJobInput, scope: string): string {
  const id = randomUUID();
  const job: LlmsJob = { id, status: "running", phase: "Starting", done: 0, total: 0 };
  jobs().set(id, job);
  prune();

  run(job, input, scope)
    .then(() => {
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message || "generate_failed";
      job.finishedAt = Date.now();
    });

  return id;
}

export function getLlmsJob(id: string): LlmsJob | null {
  return jobs().get(id) ?? null;
}
