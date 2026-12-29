/**
 * GET    /api/backup/restore/result → { result: RestoreResult | null, client?, apiKeysForForm? } —
 *        what the launcher recorded after swapping a restore in, the renderer preferences it
 *        restored, and (after a successful restore with API keys) the restored keys by Settings
 *        form field, for the API-keys form cache (mergeIntoApiKeysCache).
 * DELETE /api/backup/restore/result → { ok: true } — dismiss all of it once the page has shown
 *        the result and written the preferences.
 */

import { NextResponse } from "next/server";
import { dismissRestoreResult, readRestoreResult } from "@/lib/backup/restore";
import { fail } from "../../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await readRestoreResult());
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE() {
  try {
    await dismissRestoreResult();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
