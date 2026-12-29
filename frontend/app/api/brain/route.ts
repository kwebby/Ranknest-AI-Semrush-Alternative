/**
 * DELETE /api/brain?scope= → forget everything one Brain has recorded (General when no scope
 * is given); `?all=1` forgets every Brain.
 *
 * The ingest ledger survives on purpose, so a later backfill does not re-create what the user
 * just asked to forget; only activity from now on is remembered. Pause remembering (see
 * /api/brain/prefs) to stop that too.
 */

import { type NextRequest, NextResponse } from "next/server";
import { forgetAll } from "@/lib/brain/store";
import { readScope } from "@/lib/brain/scope-param";
import { ensureScopesMigrated } from "@/lib/brain/migrate";
import { settleBeforeForget } from "@/lib/brain/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: NextRequest) {
  try {
    await ensureScopesMigrated();
    // One Brain (`?scope=`, General when empty), or every Brain with `?all=1`.
    const all = req.nextUrl.searchParams.get("all") === "1";
    const scope = all ? undefined : readScope(req.nextUrl.searchParams);
    // Writes still held or queued for this Brain would otherwise land right after the forget.
    await settleBeforeForget({ scope });
    await forgetAll(scope);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
