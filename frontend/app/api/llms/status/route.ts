/**
 * GET /api/llms/status?id=… — poll one llms.txt generation job.
 *
 * The result is only attached once the job is done, so the progress poll stays small
 * while a multi-thousand-page document is still being assembled.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getLlmsJob } from "@/lib/llms/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const id = String(req.nextUrl.searchParams.get("id") ?? "").trim();
  const job = id ? getLlmsJob(id) : null;
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });

  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.total,
    error: job.error ?? null,
    result: job.status === "done" ? job.result : null,
  });
}
