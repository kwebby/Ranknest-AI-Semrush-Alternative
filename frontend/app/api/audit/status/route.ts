import { NextResponse, type NextRequest } from "next/server";
import { getAuditJob } from "@/lib/audit/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/audit/status?id=… → progress for a running audit, and the full report once
 * it's done. The report is withheld until then so a poll every second doesn't ship a
 * multi-megabyte payload on every tick. `startedAt` lets the page show how long a crawl
 * has been going, including one it reattached to.
 *
 * 404 `not_found` means the job is gone: jobs live in memory, so the app restarted.
 * `error` is a short code; the raw failure (`detail`) stays on the server.
 *
 * `savedId`, once done, is the history id the run was saved under, so the page can open its
 * report at /seo/audit/<savedId>. Null while running, and when a finished run couldn't be saved.
 */
export async function GET(req: NextRequest) {
  const id = String(req.nextUrl.searchParams.get("id") ?? "").trim();
  const job = id ? getAuditJob(id) : null;
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });

  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.total,
    domain: job.domain,
    startedAt: job.startedAt,
    error: job.error ?? null,
    report: job.status === "done" ? job.report : null,
    savedId: job.status === "done" ? (job.savedId ?? null) : null,
  });
}
