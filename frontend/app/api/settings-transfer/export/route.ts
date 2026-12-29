/**
 * POST /api/settings-transfer/export — SettingsSelection → { ref, name, bytes, path, summary }.
 *
 * Builds a `.rnsettings` file in <data>/.backup-work/exports. The page then downloads it through
 * /api/backup/download?kind=export&ref=<ref>. Only the plaintext summary comes back here —
 * never a value, and never the file's contents.
 *
 * 400 passphrase_required when a secret section is ticked without a passphrase of at least 10
 * characters. 403 cross_site for anything but a same-site JSON request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { errorBody } from "@/lib/backup/jobs";
import { exportSettingsFile } from "@/lib/backup/settings";
import { SETTINGS_SECTIONS, type SettingsSelection } from "@/lib/backup/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const badRequest = (error: string) => NextResponse.json({ error, code: "bad_request" }, { status: 400 });

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as Partial<SettingsSelection> | null;
  if (!body || typeof body !== "object") return badRequest("The request was not valid JSON.");
  const sections = Array.isArray(body.sections)
    ? body.sections.filter((s) => SETTINGS_SECTIONS.some((d) => d.id === s))
    : [];
  if (!sections.length) return badRequest("Tick at least one section to export.");
  if (body.passphrase !== undefined && typeof body.passphrase !== "string") return badRequest("The passphrase must be text.");

  try {
    const out = await exportSettingsFile({
      sections,
      providers: Array.isArray(body.providers) ? body.providers : undefined,
      passphrase: body.passphrase,
      client: body.client && typeof body.client === "object" ? body.client : undefined,
      label: typeof body.label === "string" ? body.label : undefined,
    });
    return NextResponse.json(out);
  } catch (err) {
    const { body: payload, status } = errorBody(err);
    return NextResponse.json(payload, { status });
  }
}
