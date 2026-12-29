/**
 * PUT /api/backup/config — a partial BackupConfig (without version and history) → the saved
 * BackupConfig. Validated: keep counts 1–50, daily/weekly, known destinations, and a local
 * folder that is absolute, writable and not one RanknestAI replaces on restore (or null for
 * the default). 400 `bad_request` with a plain message otherwise.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { updateBackupConfig } from "@/lib/backup/config";
import { fail, readJson } from "../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    return NextResponse.json(await updateBackupConfig(await readJson(req)));
  } catch (err) {
    return fail(err);
  }
}
