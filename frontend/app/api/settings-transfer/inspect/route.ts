/**
 * POST /api/settings-transfer/inspect — { source: SettingsSource } → SettingsInspectResult.
 *
 * Opens a settings file without its passphrase: checks it is a RanknestAI settings file this
 * version can read and returns its plaintext summary plus a token for preview and apply. The
 * parsed file stays in server memory under the token for an hour.
 *
 * Sources: `path` (an absolute path to a .rnsettings file),
 * `upload` (a ref from POST /api/backup/upload) or `team` (the file an admin published to the
 * team's Supabase project).
 *
 * 400 corrupt / incompatible, 404 not_found, supabase_* codes for the team source. 403
 * cross_site for anything but a same-site JSON request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { errorBody } from "@/lib/backup/jobs";
import { inspectSettings } from "@/lib/backup/settings";
import type { SettingsSource } from "@/lib/backup/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { source?: SettingsSource } | null;
  const source = body?.source;
  if (!source || typeof source !== "object" || !["path", "upload", "team"].includes(source.kind)) {
    return NextResponse.json({ error: "Choose where to import settings from.", code: "bad_request" }, { status: 400 });
  }
  try {
    return NextResponse.json(await inspectSettings(source));
  } catch (err) {
    const { body: payload, status } = errorBody(err);
    return NextResponse.json(payload, { status });
  }
}
