/**
 * POST /api/backup/restore/stage RestoreStageRequest → { jobId }.
 * The job (kind "restore-stage", result RestoreStageResult) verifies the backup and builds the
 * replacement data next to the live data; the swap happens on "Restart now". 409 busy while
 * another backup, restore or cleanup runs.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { startStageJob } from "@/lib/backup/restore";
import { fail, readJson } from "../../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const job = startStageJob(await readJson(req));
    return NextResponse.json({ jobId: job.id });
  } catch (err) {
    return fail(err);
  }
}
