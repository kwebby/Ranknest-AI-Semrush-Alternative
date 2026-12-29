import { type NextRequest, NextResponse } from "next/server";
import { getJob } from "@/lib/internal-links/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/internal-links/status?id=… → live progress for a job started by
 * POST /api/internal-links/job.
 *
 * The map is only sent once the job is done — it is megabytes on a large site and the
 * client polls this every 1.5s.
 *
 * `saved` says whether it's in the saved crawls ("yes", "no" or "unknown"), and `runId` is
 * the one it was saved as. A save that outlasts its limit can still end later, so after
 * "unknown" the same job can answer "yes" or "no" (lib/internal-links/jobs).
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") || "";
  const job = getJob(id);
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });

  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.total,
    error: job.error ?? null,
    map: job.status === "done" ? job.map : null,
    runId: job.runId ?? null,
    saved: job.saved ?? "unknown",
  });
}
