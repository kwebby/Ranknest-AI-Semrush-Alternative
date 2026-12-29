/**
 * GET  /api/backup/jobs/[id] — the job's JobState (poll it).
 * POST /api/backup/jobs/[id] { action: "cancel" } — ask it to stop → JobState. Cancel is
 *      ignored once a job has passed the point where stopping would leave things half done.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { BadRequest } from "@/lib/backup/create";
import { BackupError, cancelJob, getJob } from "@/lib/backup/jobs";
import { fail, readJson } from "../../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function gone(): BackupError {
  return new BackupError("not_found", "That job is no longer known. It may have finished more than an hour ago.");
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getJob(id);
  return job ? NextResponse.json(job) : fail(gone());
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { id } = await params;
  try {
    const body = (await readJson(req)) as { action?: unknown } | null;
    if (body?.action !== "cancel") throw new BadRequest("Unknown action.");
    const job = cancelJob(id);
    if (!job) throw gone();
    return NextResponse.json(getJob(id) ?? job);
  } catch (err) {
    return fail(err);
  }
}
