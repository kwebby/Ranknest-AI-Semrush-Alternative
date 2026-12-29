import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { issueRenderToken, renderDocUrl } from "@/lib/reports/docs";
import { getReportJob } from "@/lib/reports/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/reports/jobs/<jobId>/view  (JSON, same site)
 *   → { url } — a one-time link to the HTML report of a job that could not print (pdf_unavailable:
 *     no browser to print with). The user opens it in a new window and uses the browser's Save as PDF.
 *     Each press mints a fresh link: a render token is spent by the first load.
 *   → 404 when the job is unknown, did not end that way, or its document has expired (an hour).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { jobId } = await params;
  const job = getReportJob(jobId);
  if (!job || job.status !== "error" || !job.error?.htmlFallback || !job.docId) {
    return NextResponse.json({ error: "not_found", message: "There is no HTML report for this job." }, { status: 404 });
  }
  const token = await issueRenderToken(job.docId);
  if (!token) {
    return NextResponse.json({ error: "expired", message: "This report has expired. Make it again." }, { status: 404 });
  }
  return NextResponse.json({ url: renderDocUrl(job.docId, token) }, { headers: { "Cache-Control": "no-store" } });
}
