/**
 * POST /api/backup/restore/discard { token?, stagingId? } → { ok: true }.
 * Forgets an inspected backup (deleting it when it was downloaded or uploaded for this restore)
 * and/or deletes a staged restore the user decided not to apply.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { discardRestore } from "@/lib/backup/restore";
import { fail, readJson } from "../../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = (await readJson(req)) as { token?: unknown; stagingId?: unknown } | null;
    await discardRestore(body ?? {});
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
