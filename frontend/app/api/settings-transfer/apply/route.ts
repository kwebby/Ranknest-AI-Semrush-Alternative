/**
 * POST /api/settings-transfer/apply — { token, passphrase?, choices } → SettingsApplyResult.
 *
 * `choices` maps each section to "merge" (fill only what is empty on this machine), "replace"
 * (overwrite what the file has; nothing else is deleted) or "skip"; a section left out is
 * skipped. .env.local and the database are written here; the localStorage entries come back in
 * `client` for the renderer to write, with `apiKeysForForm` for the API-keys form cache.
 *
 * 400 passphrase_required / bad_passphrase, 404 not_found when the token expired, 409 busy while
 * a restore is being prepared. 403 cross_site for anything but a same-site JSON request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { errorBody } from "@/lib/backup/jobs";
import { applySettingsImport } from "@/lib/backup/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { token?: unknown; passphrase?: unknown; choices?: unknown } | null;
  if (!body || typeof body.token !== "string" || !body.choices || typeof body.choices !== "object") {
    return NextResponse.json({ error: "Choose what to import first.", code: "bad_request" }, { status: 400 });
  }
  const passphrase = typeof body.passphrase === "string" && body.passphrase ? body.passphrase : undefined;
  try {
    return NextResponse.json(await applySettingsImport(body.token, passphrase, body.choices));
  } catch (err) {
    const { body: payload, status } = errorBody(err);
    return NextResponse.json(payload, { status });
  }
}
