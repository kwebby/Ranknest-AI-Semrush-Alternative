import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { getReportJob, viewReportJob } from "@/lib/reports/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/reports/jobs/<jobId>
 *   → { job: { id, runId, status: running|done|error, step, stepText, elapsedMs, result?, error? } }
 *   → 404 { error: "not_found" } once the job is unknown (the app restarted, or it finished more
 *     than half an hour ago).
 *
 * DELETE /api/reports/jobs/<jobId>  (JSON, same site) → { ok: true }: stops a running job. Nothing
 * it made is kept; a job that already finished is left as it is.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const job = getReportJob(jobId);
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  return NextResponse.json({ job: viewReportJob(job) }, { headers: NO_STORE });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { jobId } = await params;
  const job = getReportJob(jobId);
  if (!job) return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  if (job.status === "running") job.controller.abort(new Error("canceled"));
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
