/**
 * In-process job registry for Brand Performance runs.
 *
 * A full analysis takes minutes (many DataForSEO calls plus three LLM round-trips), far
 * longer than a request may hang, so POST /api/geo/brand-performance/job starts the work
 * and returns an id the client polls .../status against.
 *
 * The map hangs off globalThis so a dev-server hot reload doesn't orphan running jobs,
 * and it is pruned to 30 entries once it passes 40 — oldest *finished* first, never a
 * running one. A report that can't be saved to history doesn't fail the job the user is
 * watching: it's kept, and can be saved again for free (./brandperf-unsaved).
 *
 * ONE ANALYSIS, ONE PAYMENT: a run costs money, so the same analysis never runs twice at once.
 * startBrandPerfJob returns the one that's already running, whoever asked first: a page that was left
 * and opened again, another tab or AI chat. Two are the same only when everything that changes the
 * report, or where it's saved, is the same (keyOf). It finds or starts one with no `await` in between,
 * so nothing can come in the middle. A run counts as running until its report is saved. Otherwise,
 * someone could pay again before the first report could be found. If the report can't be saved, it's
 * kept, and the same analysis returns it until it's saved. After that, or after a run that failed, the
 * next request starts a new one. If it can't tell what's being kept, it throws and starts nothing.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { brainScopeOf } from "@/lib/brain/scope";
import { brandFromDomain, compact, normalizeDomain } from "./aivis-demo";
import { competitorNames } from "./brandRows";
import { brandPerformance, type BrandPerformanceOpts } from "./brandperf";
import { KEPT_MAX, inTime, keepReport, keptCount, saveAgain, saveKept, waitToSave, waitingById, waitingByKey, type KeptReport } from "./brandperf-unsaved";
import type { BrandPerfReport } from "./types";

export type BrandPerfJobStatus = "running" | "done" | "error";

export type BrandPerfJob = {
  id: string;
  status: BrandPerfJobStatus;
  phase: string;
  done: number;
  total: number;
  domain: string;
  brand: string;
  startedAt: number;
  finishedAt?: number;
  report?: BrandPerfReport;
  /** History id of the saved report, when the save succeeded. */
  reportId?: string;
  error?: string;
};

/** What an analysis is of, exactly as lib/geo/brandperf.ts uses it. */
export type BrandPerfChoices = {
  domain: string;
  /** Its case is kept: it's the search keyword, and it's in the AI's prompt and the report. */
  brand: string;
  /**
   * Up to 4, in order and as typed, because the AI's prompt has them that way. Repeats and the brand
   * itself are left out. With none, the analysis finds its own, which is different from any list.
   */
  competitors: string[];
  locationName: string;
  languageCode: string;
};

/** The same steps brandPerformance() starts with. components/brandperf/__tests__/jobs.test.ts checks them against it. */
export function brandPerfChoices(opts: BrandPerformanceOpts): BrandPerfChoices {
  const domain = normalizeDomain(opts.domain);
  const brand = opts.brand?.trim() || brandFromDomain(domain);
  return {
    domain,
    brand,
    competitors: competitorNames(opts.competitors ?? [], brand).slice(0, 4),
    locationName: opts.locationName || "United States",
    languageCode: opts.languageCode || "en",
  };
}

/** A job with what it's of, and the Brain its report is saved in. */
export type TrackedBrandPerfJob = BrandPerfJob & { choices: BrandPerfChoices; scope: string; key: string };

/** How long a finished job waits for its report to be saved, before it's shown as not saved yet. */
const SAVE_WAIT = 20_000;

/** There's no room to keep another paid report if it couldn't be saved, so none is paid for. */
export const NO_ROOM = "unsaved_full";

/** Two analyses with the same key are the same one. Anything that could change the report, or where it's saved, must be in it. */
const keyOf = (c: BrandPerfChoices, scope: string): string =>
  JSON.stringify([scope, c.domain, c.brand, c.competitors, c.locationName, c.languageCode]);

const globalScope = globalThis as typeof globalThis & { __seofyBrandPerfJobs?: Map<string, TrackedBrandPerfJob> };

function jobs(): Map<string, TrackedBrandPerfJob> {
  if (!globalScope.__seofyBrandPerfJobs) globalScope.__seofyBrandPerfJobs = new Map<string, TrackedBrandPerfJob>();
  return globalScope.__seofyBrandPerfJobs;
}

/** The running job of exactly this analysis, or null. */
function running(key: string): TrackedBrandPerfJob | null {
  return [...jobs().values()].find((job) => job.key === key && job.status === "running") ?? null;
}

/** A finished job whose report isn't saved yet. It may be from before the app restarted. */
const fromKept = (kept: KeptReport): TrackedBrandPerfJob =>
  jobs().get(kept.id) ?? {
    id: kept.id,
    status: "done",
    phase: "Complete",
    done: 5,
    total: 5,
    domain: kept.choices.domain,
    brand: kept.report.brand,
    startedAt: kept.finishedAt,
    finishedAt: kept.finishedAt,
    report: kept.report,
    choices: kept.choices,
    scope: kept.scope,
    key: kept.key,
  };

/**
 * What startBrandPerfJob returns instead of starting this analysis: the same one, either still running
 * or finished but not saved yet. Free. It throws KeptUnavailable when it can't tell.
 */
export function joinableBrandPerfJob(opts: BrandPerformanceOpts, scope: string): TrackedBrandPerfJob | null {
  const key = keyOf(brandPerfChoices(opts), brainScopeOf(scope));
  const job = running(key);
  if (job) return job;
  const kept = waitingByKey(key);
  return kept && fromKept(kept.kept);
}

/**
 * The finished runs in this Brain with this brandPerfKey, whichever competitors they used: what Analyze
 * opens. If this changes while you look for a saved report, look again. It's all of them, not the last
 * one, because they can finish in a different order than they started, or in the same millisecond.
 */
export function finishedRuns(subject: string, scope: string): string {
  const brain = brainScopeOf(scope);
  const about = ({ domain, brand, locationName, languageCode }: BrandPerfChoices) => brandPerfKey(domain, brand, locationName, languageCode);
  return [...jobs().values()]
    .filter((job) => job.status === "done" && job.scope === brain && about(job.choices) === subject)
    .map((job) => job.id)
    .join();
}

/** A Brain's running jobs, newest first, for a page that wasn't open when they started. */
export function runningBrandPerfJobs(scope: string): TrackedBrandPerfJob[] {
  const brain = brainScopeOf(scope);
  return [...jobs().values()].reverse().filter((job) => job.status === "running" && job.scope === brain);
}

/** Cache key for a saved report — domain+brand+locale, all normalised. */
export const brandPerfKey = (domain: string, brand: string, locationName: string, languageCode: string): string =>
  `${normalizeDomain(domain)}::${brand.trim().toLowerCase()}::${locationName.trim().toLowerCase()}::${languageCode.trim().toLowerCase()}`;

/** Drop the oldest finished jobs once the map grows past 40, down to 30. */
function prune(): void {
  const map = jobs();
  if (map.size < 40) return;
  for (const job of [...map.values()]
    .filter((job) => job.status !== "running")
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    .slice(0, map.size - 30)) {
    map.delete(job.id);
  }
}

/**
 * Kick off a run in the background and return its poll id immediately. If the same analysis is already
 * running, or finished but isn't saved yet, that one's id is returned, and nothing more is started, paid
 * for or saved. It throws, and starts nothing, when it can't tell (KeptUnavailable) or there's no room
 * to keep another report (NO_ROOM).
 *
 * `scope` is the Brain the saved report is filed under, captured by the route while its request
 * is alive: the save happens minutes later, when there is no selected-property cookie to read.
 * `via` labels a run AI chat started the way its other saved runs are (lib/ai/tools/saved): the
 * History drawer's subtitle ends with `via.tag` ("AI chat") and history.meta carries `via.meta`.
 * Whoever started the run decides its label. Joining it changes nothing about how it's saved.
 */
/**
 * Whether a new analysis can't start because reports that are paid for are waiting to be saved and
 * there's no room to keep another. Running ones count, because each may need a place.
 */
export function noRoom(): boolean {
  const others = [...jobs().values()].filter((other) => other.status === "running").length;
  return keptCount() + others >= KEPT_MAX;
}

export function startBrandPerfJob(
  opts: BrandPerformanceOpts,
  run: { scope?: string; via?: { tag: string; meta: Record<string, unknown> } } = {},
): string {
  // No `await` between looking and starting: two requests at once must get the same job.
  const choices = brandPerfChoices(opts);
  const scope = brainScopeOf(run.scope ?? "");
  const same = joinableBrandPerfJob(opts, scope);
  if (same) return same.id;
  if (noRoom()) throw new Error(NO_ROOM);

  const id = randomUUID();
  const brand = opts.brand?.trim() || "";
  const job: TrackedBrandPerfJob = {
    id,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 5,
    domain: opts.domain,
    brand,
    startedAt: Date.now(),
    choices,
    scope,
    key: keyOf(choices, scope),
  };
  jobs().set(id, job);
  prune();

  brandPerformance(opts, (progress) => {
    job.phase = progress.phase;
    job.done = progress.done;
    job.total = progress.total;
  })
    .then(async (report) => {
      // Saved before the job reads as done, so the first poll that sees "done" (the page's status
      // route or AI chat's job_wait) already has the History id its permalink needs. It also means
      // nobody can pay again while it's being saved: until it can be found, they join this run.
      // Without DataForSEO the service answers with the demo report: shown, never remembered.
      if (!report.demo) {
        const subject = brandPerfKey(report.domain, report.brand, report.locationName, report.languageCode);
        // Kept first, so nothing that goes wrong from here on can lose it.
        keepReport({
          id,
          key: job.key,
          subject,
          scope,
          choices,
          report,
          finishedAt: Date.now(),
          save: {
            tool: "brandperf",
            query: subject,
            location: report.locationName,
            language: report.languageCode,
            title: `${report.brand} — Brand Performance`,
            subtitle: `SoV ${report.sov}% · sentiment ${report.sentiment.score} · ${compact(report.mentions)} mentions${run.via ? ` · ${run.via.tag}` : ""}`,
            data: { report },
            dedupe: false,
            scope,
            // The job finds its report even after the app restarts, and the report says which competitors it was asked for.
            meta: { ...run.via?.meta, jobId: id, competitors: choices.competitors },
          },
        });
        const saving = saveKept(id, true).then((saved) => void (job.reportId = saved));
        await inTime(saving, SAVE_WAIT, () => new Error("still saving")).catch((err: Error) => {
          console.error("[brandperf] a report isn't saved yet, so it's being kept:", String(err?.message ?? err).slice(0, 200));
          waitToSave(id);
        });
      }
      job.report = report;
      // the service may have inferred the brand from the domain
      job.brand = report.brand;
      job.status = "done";
      job.phase = "Complete";
      job.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      job.status = "error";
      job.error = err.message || "brandperf_failed";
      job.finishedAt = Date.now();
    });

  return id;
}

/** Current state of a job, or null when the id is unknown (or was pruned). */
export function getBrandPerfJob(id: string): BrandPerfJob | null {
  try {
    return getTrackedBrandPerfJob(id);
  } catch {
    return null;
  }
}

/**
 * The same, with its choices and Brain. A report that isn't saved yet is found even after the app
 * restarts. It throws KeptUnavailable when it can't tell.
 */
export function getTrackedBrandPerfJob(id: string): TrackedBrandPerfJob | null {
  const job = jobs().get(id);
  if (job) return job;
  const kept = waitingById(id);
  return kept && fromKept(kept.kept);
}

/** Saves a finished report that isn't saved yet, for the property it belongs to. It's free, and it's only ever saved once. */
export async function saveBrandPerfJob(id: string, scope: string): Promise<string> {
  const saved = await saveAgain(id, brainScopeOf(scope));
  const job = jobs().get(id);
  if (job) job.reportId = saved;
  return saved;
}
