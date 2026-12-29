import { type NextRequest, NextResponse } from "next/server";
import { getTemplateJob } from "@/lib/carousels/template-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/carousels/templates/status?id=<jobId>
 * Poll target for POST /api/carousels/templates. The saved template is only attached
 * once the ingest job is done.
 */
export async function GET(req: NextRequest) {
  const id = String(req.nextUrl.searchParams.get("id") ?? "").trim();
  const job = id ? getTemplateJob(id) : null;
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    error: job.error ?? null,
    template: job.status === "done" ? job.template : null,
  });
}
