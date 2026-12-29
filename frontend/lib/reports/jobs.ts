/**
 * Report jobs: a client PDF takes a minute (read the run, an AI call, layout, print), so the route
 * starts one and the sheet polls it — GET /api/reports/jobs/<jobId>.
 *
 * In memory, on globalThis so Next's route bundles (and dev reloads) share one registry. A job
 * outlives its page: closing the sheet does not stop it, and reopening it for the same run finds
 * it again (latestReportJobFor). Finished jobs are kept for JOB_KEEP_MS so a late poll still reads
 * the result, then dropped. Quitting the app loses a running job, as it does an audit's.
 *
 * Server-only.
 */

import { randomBytes } from "node:crypto";

export type ReportStep = "reading" | "writing" | "layout" | "printing";

export const REPORT_STEP_TEXT: Record<ReportStep, string> = {
  reading: "Reading the audit",
  writing: "Writing the summary",
  layout: "Laying out the pages",
  printing: "Printing the PDF",
};

export interface ReportJobItem {
  id: string;
  seq: number;
  url: string;
  title: string;
  kind: "pdf";
}

export interface ReportJobResult {
  item: ReportJobItem;
  /** The page-1 image in the Library, when the print produced one. */
  coverUrl: string | null;
  pages: number;
  /** "builtin" when the words came from the digest alone (no AI, or the user asked). */
  writer: "ai" | "builtin";
  /** Plain words about a substitution (no AI set up, the AI's answer unusable). */
  note: string | null;
  /** Fonts the look asked for that could not be downloaded: the PDF printed in the system font. */
  missingFonts: string[];
}

export interface ReportJobError {
  code: string;
  message: string;
  /** pdf_unavailable: the document is kept, and POST …/view hands out a link to open it. */
  htmlFallback?: boolean;
  /** The failure came from the AI writer; the user can make the report without it. */
  canUseBuiltIn?: boolean;
}

export interface ReportJob {
  id: string;
  kind: "audit-pdf";
  runId: string;
  status: "running" | "done" | "error";
  step: ReportStep;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  result?: ReportJobResult;
  error?: ReportJobError;
  /** Kept server-side: the render document of a pdf_unavailable job. */
  docId?: string;
  controller: AbortController;
}

/** What GET answers: everything but the controller and the document id. */
export type ReportJobView = Omit<ReportJob, "controller" | "docId"> & { stepText: string; elapsedMs: number };

export const JOB_KEEP_MS = 30 * 60_000;
const JOB_ID_RE = /^[a-f0-9]{24}$/;

const g = globalThis as typeof globalThis & { __rnReportJobs?: Map<string, ReportJob> };
function jobs(): Map<string, ReportJob> {
  g.__rnReportJobs ??= new Map();
  return g.__rnReportJobs;
}

function prune(now = Date.now()): void {
  for (const [id, job] of jobs()) {
    if (job.status !== "running" && now - (job.finishedAt ?? job.updatedAt) > JOB_KEEP_MS) jobs().delete(id);
  }
}

export const isReportJobId = (v: unknown): v is string => typeof v === "string" && JOB_ID_RE.test(v);

export function createReportJob(runId: string): ReportJob {
  prune();
  const now = Date.now();
  const job: ReportJob = {
    id: randomBytes(12).toString("hex"),
    kind: "audit-pdf",
    runId,
    status: "running",
    step: "reading",
    startedAt: now,
    updatedAt: now,
    controller: new AbortController(),
  };
  jobs().set(job.id, job);
  return job;
}

export function getReportJob(id: string): ReportJob | null {
  if (!isReportJobId(id)) return null;
  prune();
  return jobs().get(id) ?? null;
}

/** The running job for a run, if any (a second "Write" joins it rather than starting another). */
export function runningReportJobFor(runId: string): ReportJob | null {
  for (const job of jobs().values()) if (job.runId === runId && job.status === "running") return job;
  return null;
}

/** The newest job for a run (running or recently finished), for a sheet that reopens. */
export function latestReportJobFor(runId: string): ReportJob | null {
  prune();
  let best: ReportJob | null = null;
  for (const job of jobs().values()) if (job.runId === runId && (!best || job.startedAt > best.startedAt)) best = job;
  return best;
}

export function setReportStep(job: ReportJob, step: ReportStep): void {
  if (job.status !== "running") return;
  job.step = step;
  job.updatedAt = Date.now();
}

export function finishReportJob(job: ReportJob, result: ReportJobResult): void {
  job.status = "done";
  job.result = result;
  job.finishedAt = job.updatedAt = Date.now();
}

export function failReportJob(job: ReportJob, error: ReportJobError, docId?: string): void {
  job.status = "error";
  job.error = error;
  if (docId) job.docId = docId;
  job.finishedAt = job.updatedAt = Date.now();
}

export function viewReportJob(job: ReportJob, now = Date.now()): ReportJobView {
  const { controller: _c, docId: _d, ...rest } = job;
  void _c;
  void _d;
  return { ...rest, stepText: REPORT_STEP_TEXT[job.step], elapsedMs: (job.finishedAt ?? now) - job.startedAt };
}
