/**
 * In-process registry for brand builds — a build takes ~1–2 minutes (headless render
 * + LLM pass), far longer than a request should hold open, so POST /api/brand/build
 * returns a job id the client polls.
 *
 * Kept on globalThis so Next's dev-mode module reloading doesn't lose running jobs.
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { recordBrandVoice } from "@/lib/brain/activity";
import { buildBrandBrain } from "./build";
import { getBrain } from "./store";
import type { BrandJob } from "./types";

const registry = globalThis as typeof globalThis & { __seofyBrandJobs?: Map<string, BrandJob> };

function jobs(): Map<string, BrandJob> {
  return (registry.__seofyBrandJobs ??= new Map<string, BrandJob>());
}

/**
 * Kick off a build and return its id immediately. The promise is deliberately not
 * awaited — the job object is mutated in place as progress ticks arrive.
 *
 * A finished build is recorded in the property's Brain. Only here: a build is always the
 * user's (the scheduled refresh, /api/cron, doesn't rebuild Brand Voices).
 */
export function startBrandBuild(property: string): string {
  const id = randomUUID();
  const job: BrandJob = {
    id,
    property,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 4,
    startedAt: Date.now(),
  };
  jobs().set(id, job);

  // keep the map bounded: past 30 entries, drop the oldest back down to 20
  const all = jobs();
  if (!(all.size <= 30)) {
    for (const old of [...all.values()].sort((a, b) => a.startedAt - b.startedAt).slice(0, all.size - 20)) {
      all.delete(old.id);
    }
  }

  buildBrandBrain(property, (progress) => {
    job.phase = progress.phase;
    job.done = progress.done;
    job.total = progress.total;
  })
    .then((result) => {
      job.result = result;
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
      void getBrain(property)
        .then(recordBrandVoice)
        .catch(() => undefined);
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message;
      job.finishedAt = Date.now();
    });

  return id;
}

export function getBrandJob(id: string): BrandJob | null {
  return jobs().get(id) ?? null;
}

/**
 * The build still running for `property`, if any — AI chat joins it rather than starting a second
 * build of the same site (two would race to save the same row).
 */
export function findRunningBrandJob(property: string): BrandJob | null {
  for (const job of jobs().values()) if (job.property === property && job.status === "running") return job;
  return null;
}
