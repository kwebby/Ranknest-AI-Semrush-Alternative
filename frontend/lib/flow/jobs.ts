/**
 * In-process registry for Flow's background work.
 *
 * Research reads ten pages and calls three AI engines; a generate can run for minutes.
 * None of that fits in a request, so POST /api/flow/job returns an id the canvas polls
 * and the job object is mutated in place as progress ticks arrive.
 *
 * Kept on globalThis so Next's dev-mode module reloading doesn't orphan running jobs,
 * and capped at 40 entries (finished ones trimmed back to 25) because a long session can
 * otherwise pin every result it has ever produced in memory. Running jobs are never trimmed.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { runResearch } from "@/lib/flow/research";
import { runGenerate, runOutline, runRepurpose } from "@/lib/flow/generate";
import { runFactCheck } from "@/lib/flow/factcheck";
import type {
  Depth,
  FactReport,
  FlowJob,
  FlowJobKind,
  GenerateInput,
  GenerateResult,
  OutlineInput,
  OutlineResult,
  ProgressFn,
  RepurposeInput,
  ResearchDigest,
} from "@/lib/flow/types";

const registry = globalThis as typeof globalThis & { __seofyFlowJobs?: Map<string, FlowJob> };

function jobs(): Map<string, FlowJob> {
  return (registry.__seofyFlowJobs ??= new Map<string, FlowJob>());
}

/**
 * Keep the map bounded: past 40 entries, drop the oldest FINISHED jobs back down to 25. A running
 * job is never dropped — its poller (the canvas, or AI chat waiting on it) would read "no such
 * job" and lose a write that is still being paid for; once it finishes it is fair game.
 */
export function pruneFlowJobs(): void {
  const all = jobs();
  if (all.size <= 40) return;
  for (const old of [...all.values()]
    .filter((j) => j.status !== "running")
    .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))
    .slice(0, all.size - 25)) {
    all.delete(old.id);
  }
}

/**
 * Register a job, start it, and return its id immediately. The promise is deliberately
 * not awaited — the canvas learns about progress by polling the job object.
 */
function start<T>(kind: FlowJobKind, nodeId: string | null, run: (onProgress: ProgressFn) => Promise<T>): string {
  const id = randomUUID();
  const job: FlowJob<T> = {
    id,
    kind,
    nodeId,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 4,
    startedAt: Date.now(),
  };
  jobs().set(id, job as FlowJob);
  pruneFlowJobs();

  run((phase, done, total) => {
    job.phase = phase;
    job.done = done;
    job.total = total;
  })
    .then((result) => {
      job.result = result;
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message;
      job.finishedAt = Date.now();
    });

  return id;
}

/** `paid`: the user agreed to the canvas's research card (researchSpend); otherwise free results only. */
export function startResearchJob(topic: string, depth: Depth, nodeId: string | null, opts: { paid?: boolean } = {}): string {
  return start<ResearchDigest>("research", nodeId, (onProgress) => runResearch(topic, depth, onProgress, { paid: opts.paid === true }));
}

export function startGenerateJob(input: GenerateInput, nodeId: string | null): string {
  return start<GenerateResult>("generate", nodeId, (onProgress) => runGenerate({ ...input, onProgress }));
}

/** Repurpose/outline are single model calls, so they fake a two-step progress bar. */
export function startRepurposeJob(input: RepurposeInput, nodeId: string | null): string {
  return start<GenerateResult>("repurpose", nodeId, async (onProgress) => {
    onProgress("Repurposing", 1, 2);
    const result = await runRepurpose(input);
    onProgress("Complete", 2, 2);
    return result;
  });
}

export function startOutlineJob(input: OutlineInput, nodeId: string | null): string {
  return start<OutlineResult>("outline", nodeId, async (onProgress) => {
    onProgress("Outlining", 1, 2);
    const result = await runOutline(input);
    onProgress("Complete", 2, 2);
    return result;
  });
}

export function startFactCheckJob(markdown: string, nodeId: string | null): string {
  return start<FactReport>("factcheck", nodeId, (onProgress) => runFactCheck(markdown, onProgress));
}

export function getFlowJob(id: string): FlowJob | null {
  return jobs().get(id) ?? null;
}
