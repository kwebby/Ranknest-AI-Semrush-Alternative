/**
 * In-memory job registry for KB syncs.
 *
 * A full crawl runs far longer than any sane HTTP request, so POST /api/kb/sync
 * kicks one off and returns a job id the UI polls. Jobs live on globalThis so they
 * survive Next's dev-mode module reloads — a plain module-level Map would silently
 * lose every running job on hot reload.
 *
 * Nothing is persisted: an app restart abandons in-flight jobs, which is correct —
 * the work itself is idempotent and the user can just sync again.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { recordKbSync } from "@/lib/brain/activity";
import { syncKnowledgeBase } from "./sync";
import type { KbSyncOptions, KbSyncJob } from "./types";

/** Trim back to KEEP once the registry passes LIMIT, oldest first. */
const LIMIT = 30;
const KEEP = 20;

const globalScope = globalThis as typeof globalThis & { __seofyKbJobs?: Map<string, KbSyncJob> };

function registry(): Map<string, KbSyncJob> {
  return (globalScope.__seofyKbJobs ??= new Map<string, KbSyncJob>());
}

/**
 * Start a sync in the background and return its job id immediately.
 *
 * Only syncs started here — by the user, from the Knowledge Base screen — are recorded in
 * the property's Brain. The scheduled refresh (/api/cron) calls syncKnowledgeBase directly and
 * is deliberately not: an automatic re-crawl is not something the user did.
 */
export function startKbSync(property: string, opts: KbSyncOptions = {}): string {
  const id = randomUUID();
  const job: KbSyncJob = {
    id,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 0,
    property,
    startedAt: Date.now(),
  };
  registry().set(id, job);

  const jobs = registry();
  if (jobs.size > LIMIT) {
    for (const old of [...jobs.values()].sort((a, b) => a.startedAt - b.startedAt).slice(0, jobs.size - KEEP)) {
      jobs.delete(old.id);
    }
  }

  // deliberately not awaited — the caller has already responded with the id
  syncKnowledgeBase(
    property,
    (progress) => {
      job.phase = progress.phase;
      job.done = progress.done;
      job.total = progress.total;
    },
    opts,
  )
    .then((result) => {
      job.result = result;
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
      recordKbSync({ property, result });
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message;
      job.finishedAt = Date.now();
    });

  return id;
}

export function getKbSyncJob(id: string): KbSyncJob | null {
  return registry().get(id) ?? null;
}

/**
 * The newest sync of `property` this app session knows (running or finished), or null. AI chat
 * joins a running one rather than embedding the same site twice, and reports the last one's
 * outcome. A restart forgets them all, like every other job here.
 */
export function latestKbSyncJob(property: string): KbSyncJob | null {
  let latest: KbSyncJob | null = null;
  for (const job of registry().values()) {
    if (job.property === property && (!latest || job.startedAt >= latest.startedAt)) latest = job;
  }
  return latest;
}
