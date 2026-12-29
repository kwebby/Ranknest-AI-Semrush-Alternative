/**
 * POST /api/backup/restore/inspect { source: RestoreSource } → { jobId }.
 * The job (kind "restore-inspect", result RestoreInspectResult) locates or downloads the backup
 * and reads its manifest; nothing is changed. Light, so it may run beside a backup or cleanup.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { startInspectJob } from "@/lib/backup/restore";
import type { RestoreSource } from "@/lib/backup/types";
import { fail, readJson } from "../../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = (await readJson(req)) as { source?: RestoreSource } | null;
    const job = startInspectJob(body?.source as RestoreSource);
    return NextResponse.json({ jobId: job.id });
  } catch (err) {
    return fail(err);
  }
}
