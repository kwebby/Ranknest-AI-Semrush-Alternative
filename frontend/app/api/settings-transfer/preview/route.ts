/**
 * POST /api/settings-transfer/preview — { token, passphrase?, clientKeys } → SettingsImportPreview.
 *
 * Unlocks the file opened by inspect and compares every item with this machine (.env.local,
 * the database, and `clientKeys` — the renderer's localStorage, of which only the client-section
 * keys are kept) as empty / same / different. Nothing is written. Values never come back, only
 * names and states.
 *
 * 400 passphrase_required / bad_passphrase (a wrong passphrase and a tampered file look the
 * same), 404 not_found when the token expired. 403 cross_site for anything but a same-site JSON
 * request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { errorBody } from "@/lib/backup/jobs";
import { previewSettingsImport } from "@/lib/backup/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { token?: unknown; passphrase?: unknown; clientKeys?: unknown } | null;
  if (!body || typeof body.token !== "string") {
    return NextResponse.json({ error: "Choose the settings file again.", code: "bad_request" }, { status: 400 });
  }
  const passphrase = typeof body.passphrase === "string" && body.passphrase ? body.passphrase : undefined;
  try {
    return NextResponse.json(await previewSettingsImport(body.token, passphrase, body.clientKeys));
  } catch (err) {
    const { body: payload, status } = errorBody(err);
    return NextResponse.json(payload, { status });
  }
}
