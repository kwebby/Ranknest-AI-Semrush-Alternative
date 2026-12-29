import { type NextRequest, NextResponse } from "next/server";
import { usedCompetitors } from "@/components/brandperf/model";
import { brainScopeOf } from "@/lib/brain/scope";
import { getTrackedBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { savedByJob } from "@/lib/geo/brandperf-saved";
import { waitingById } from "@/lib/geo/brandperf-unsaved";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/brand-performance/status?id=… → the job's progress.
 * The report is only attached once the job is done, so the poller stays small while a
 * run is in flight. An unknown id is a 404 — the job map is in-process and pruned — unless
 * its report was saved, which is then read from History. When that can't be read, it's a 503
 * "unknown", because the report may be there. `unsaved` means a finished report isn't saved yet.
 *
 * With `property`, the job must belong to that property's Brain. Otherwise it's a 404 "other_property",
 * so a page never shows another property's analysis. It's free and never starts one.
 */
export async function GET(req: NextRequest) {
  const id = String(req.nextUrl.searchParams.get("id") ?? "");
  const property = req.nextUrl.searchParams.get("property");
  const scope = property === null ? undefined : brainScopeOf(property);
  try {
    const job = getTrackedBrandPerfJob(id);
    if (!job) {
      const saved = await savedByJob(id);
      if (saved && (scope === undefined || saved.scope === scope))
        return NextResponse.json({ status: "done", report: saved.report, reportId: saved.id, savedAt: saved.savedAt, competitors: usedCompetitors(saved.meta) });
      return NextResponse.json({ status: "error", error: "unknown_job" }, { status: 404 });
    }
    if (scope !== undefined && job.scope !== scope) return NextResponse.json({ status: "error", error: "other_property" }, { status: 404 });

    const done = job.status === "done";
    const waiting = done ? waitingById(id) : null;
    return NextResponse.json({
      status: job.status,
      phase: job.phase,
      done: job.done,
      total: job.total,
      error: job.error,
      report: done ? job.report : undefined,
      reportId: done ? job.reportId : undefined,
      competitors: done ? job.choices.competitors : undefined,
      unsaved: waiting ? { id, onDisk: waiting.onDisk } : undefined,
    });
  } catch (err) {
    // It isn't known whether the report is there, which is different from it not being there.
    console.error("[brandperf] a job couldn't be checked:", String((err as Error)?.cause ?? err).slice(0, 200));
    return NextResponse.json({ status: "unknown", error: "saved_unavailable" }, { status: 503 });
  }
}
