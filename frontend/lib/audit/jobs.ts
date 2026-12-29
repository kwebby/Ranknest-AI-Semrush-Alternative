/**
 * In-process registry for running audits.
 *
 * A full crawl takes minutes — far longer than one HTTP request should live — so
 * POST /api/audit/job kicks the work off and returns an id, and the UI polls
 * GET /api/audit/status. State lives on `globalThis` so it survives Next's dev-mode
 * module reloads; the server is one process, so no cross-worker store needed.
 *
 * Every job carries its normalized domain and Brain scope, so the page can find a crawl it
 * did not start itself: one left running when the user navigated away (reattach), or one
 * already under way when Run is pressed again (join it rather than crawl the site twice).
 * Jobs are memory only — a restart of the app forgets them, and the page says so.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { withoutSpend } from "@/lib/ai/no-spend";
import { pg } from "@/lib/db/pg";
import { auditLine, readNothing } from "./outcome";
import { auditMetaOf } from "@/lib/history/meta";
import { pruneToolHistory, saveHistory } from "@/lib/history/store";
import { normalizeDomain, runAudit } from "./service";
import type { AuditAnalysis, AuditInput, AuditJob, AuditReport } from "./types";

/**
 * A running job that has not reported progress for this long is taken to be stuck. Every phase
 * ticks far more often than this (the rendered crawl reports every 2 s even while it waits, and
 * each Lighthouse call has its own timeout), and there is no cancel yet — so without this cut-off
 * one hung crawl would block every new audit of that domain until the app restarts.
 */
const STUCK_AFTER_MS = 20 * 60_000;

/**
 * A job as the registry keeps it: the AuditJob, plus the history id its finished run was saved
 * under, so the page that watched the crawl can open the saved report straight away
 * (GET /api/audit/status → savedId). Null when it finished without a saved run: a demo report,
 * or a save that failed.
 */
export type TrackedAuditJob = AuditJob & { savedId?: string | null };

const globalStore = globalThis as typeof globalThis & {
  __seofyAuditJobs?: Map<string, TrackedAuditJob>;
};

function jobs(): Map<string, TrackedAuditJob> {
  if (!globalStore.__seofyAuditJobs) globalStore.__seofyAuditJobs = new Map();
  return globalStore.__seofyAuditJobs;
}

/** Reports are big; once we hit 40 jobs, drop the oldest finished ones back to 30. */
function prune(): void {
  const store = jobs();
  if (store.size < 40) return;
  const stale = [...store.values()]
    .filter((job) => job.status !== "running")
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    .slice(0, store.size - 30);
  for (const job of stale) store.delete(job.id);
}

/**
 * Starts the audit in the background and returns its id immediately.
 *
 * `scope` is the Brain the finished run is filed under. It must be worked out by the route
 * while its request is alive — the save below happens minutes later, long after the request
 * (and the selected-property cookie saveHistory would otherwise read) is gone.
 */
export function startAuditJob(input: AuditInput, opts: { scope?: string } = {}): string {
  const id = randomUUID();
  const now = Date.now();
  const job: TrackedAuditJob = {
    id,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 0,
    target: input.target,
    domain: normalizeDomain(input.target || input.siteUrl || ""),
    scope: opts.scope ?? "",
    siteUrl: input.siteUrl,
    startedAt: now,
    updatedAt: now,
  };
  jobs().set(id, job);
  prune();

  /** The history id the run was saved under, or null when it could not be saved. */
  async function saveRun(report: AuditReport): Promise<string | null> {
    try {
      // An audit that read nothing costs nothing: the Brain keeps it for keyword search only.
      const save = readNothing(report) ? <T,>(work: () => T): T => withoutSpend(work) : <T,>(work: () => T): T => work();
      const savedId = await save(() => saveHistory({
        tool: "audit",
        query: report.target,
        engine: null,
        title: report.target,
        subtitle: auditLine(report),
        // Keep EVERY run. With the default dedupe, saving a new audit deleted the
        // previous one for that domain, so there was no history to compare against.
        dedupe: false,
        // The config is stored with the run: a past report is only interpretable
        // alongside the switches that produced it.
        data: { report, config: input.config ?? null },
        scope: opts.scope ?? "",
        // The card summary (scores, counts, duration), so the run list never reads the report.
        meta: auditMetaOf(report),
      }));
      await pruneToolHistory("audit", report.target, 20, opts.scope ?? "").catch(() => undefined);
      return savedId;
    } catch {
      // History is a convenience; never fail a finished audit over it.
      return null;
    }
  }

  void runAudit(input, (progress) => {
    job.phase = progress.phase;
    job.done = progress.done;
    job.total = progress.total;
    job.updatedAt = Date.now();
  })
    .then(async (report) => {
      job.report = report;
      job.phase = "Saving";
      // Saved BEFORE the job reads as done: an analysis is attached to this run's row
      // (attachAuditAnalysis), so the row has to exist by the time the client can ask for one.
      // A demo report (nothing crawlable was given) is never history, nor Brain.
      job.savedId = report.demo ? null : await saveRun(report);
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
    })
    .catch((err: unknown) => {
      // runAudit only throws on a bug, so the message is a JS or database error that means
      // nothing to the user. The page gets a code it can explain; the log keeps the real one.
      console.error(`[audit] ${job.domain || job.target} failed:`, err);
      job.status = "error";
      job.error = "audit_failed";
      job.detail = err instanceof Error ? err.message : String(err);
      job.finishedAt = Date.now();
    });

  return id;
}

export function getAuditJob(id: string): TrackedAuditJob | null {
  return jobs().get(id) ?? null;
}

/**
 * The newest audit still running for this domain, or null.
 *
 * With `scope`, only a job filed under that same Brain counts: the same site audited while
 * another property was selected belongs to a different Brain, and joining it would file this
 * run's result in the wrong place. Without `scope`, any Brain matches.
 *
 * A job that has gone quiet for STUCK_AFTER_MS is skipped, so a hung crawl never blocks a fresh
 * one. Its own poller (GET /api/audit/status) still sees it as running.
 */
export function findRunningAuditJob(domain: string, scope?: string): AuditJob | null {
  const key = normalizeDomain(domain);
  if (!key) return null;
  const now = Date.now();
  let newest: AuditJob | null = null;
  for (const job of jobs().values()) {
    if (job.status !== "running" || job.domain !== key) continue;
    if (scope !== undefined && job.scope !== scope) continue;
    if (now - (job.updatedAt ?? job.startedAt) > STUCK_AFTER_MS) continue;
    if (!newest || job.startedAt > newest.startedAt) newest = job;
  }
  return newest;
}

/**
 * Attach a finished analysis to the run it was written for, in place.
 *
 * The analysis used to be saved as a NEW history row with the default dedupe, which deleted
 * every earlier audit of the domain in that Brain — the exact history startAuditJob keeps on
 * purpose. The run is found by the report's own `generatedAt`, so re-analysing an old run
 * from the history menu updates that run, not the newest one. The jsonb merge keeps the
 * stored report and config untouched without reading megabytes of report back into JS.
 *
 * Returns the updated row (for the Brain refresh), or null when no stored run matches —
 * the caller then saves the analysed report as a run of its own.
 */
export async function attachAuditAnalysis(
  report: AuditReport,
  analysis: AuditAnalysis,
): Promise<{ id: string; scope: string; createdAt: string; subtitle: string | null } | null> {
  const db = await pg();
  if (!db || !report.generatedAt) return null;
  try {
    const { rows } = await db.query<{ id: string; scope: string | null; created_at: unknown; subtitle: string | null }>(
      `UPDATE history SET data = data || jsonb_build_object('analysis', $3::jsonb)
        WHERE id = (
          SELECT id FROM history
           WHERE tool = 'audit' AND query = $1 AND data->'report'->>'generatedAt' = $2
           ORDER BY created_at DESC LIMIT 1
        )
        RETURNING id, scope, created_at, subtitle`,
      [report.target, report.generatedAt, JSON.stringify(analysis)],
    );
    const row = rows[0];
    if (!row) return null;
    const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
    return { id: String(row.id), scope: row.scope ?? "", createdAt, subtitle: row.subtitle };
  } catch {
    return null;
  }
}
