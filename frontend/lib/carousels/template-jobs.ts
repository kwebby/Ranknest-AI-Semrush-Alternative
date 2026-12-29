/**
 * In-process job registry for template ingestion — vision analysis takes far longer than
 * a request should, so POST /api/carousels/templates returns a job id immediately and the
 * client polls /api/carousels/templates/status.
 *
 * The map hangs off globalThis so Next's dev-mode module reloading doesn't lose running
 * jobs mid-flight. Nothing is persisted: a restart drops in-flight jobs, which is fine
 * because the finished template itself lives in Postgres.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { ingestTemplate, type IngestInput } from "./ingest";
import type { SavedTemplate } from "./templates-store";

export type { IngestInput };

export type TemplateJobState = {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  templateId: string;
  template?: SavedTemplate;
  error?: string;
  startedAt: number;
  finishedAt?: number;
};

const globalStore = globalThis as typeof globalThis & {
  __seofyTemplateJobs?: Map<string, TemplateJobState>;
};

function jobs(): Map<string, TemplateJobState> {
  if (!globalStore.__seofyTemplateJobs) globalStore.__seofyTemplateJobs = new Map();
  return globalStore.__seofyTemplateJobs;
}

/** Kick off ingestion and return the job id. Deliberately NOT awaited. */
export function startTemplateJob(input: IngestInput): string {
  const id = randomUUID();
  const state: TemplateJobState = {
    id,
    status: "running",
    phase: "Starting",
    templateId: input.id,
    startedAt: Date.now(),
  };
  jobs().set(id, state);

  ingestTemplate(input, (phase) => {
    state.phase = phase;
  })
    .then((template) => {
      state.template = template;
      state.status = "done";
      state.phase = "Ready";
      state.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      state.status = "error";
      state.error = err.message || "ingest_failed";
      state.finishedAt = Date.now();
    });

  return id;
}

export function getTemplateJob(id: string): TemplateJobState | null {
  return jobs().get(id) ?? null;
}
