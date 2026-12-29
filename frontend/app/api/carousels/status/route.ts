import { type NextRequest, NextResponse } from "next/server";
import { getCarouselJob } from "@/lib/carousels/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/carousels/status?id=<jobId>
 * Poll target for POST /api/carousels/job. The finished document is only attached once
 * the job is done, so a still-running poll stays small.
 */
export async function GET(req: NextRequest) {
  const id = String(req.nextUrl.searchParams.get("id") ?? "").trim();
  const job = id ? getCarouselJob(id) : null;
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.total,
    error: job.error ?? null,
    carouselId: job.carouselId ?? null,
    doc: job.status === "done" ? job.doc : null,
  });
}
