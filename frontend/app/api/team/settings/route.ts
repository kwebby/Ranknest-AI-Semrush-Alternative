import { NextResponse, type NextRequest } from "next/server";
import { BackupError } from "@/lib/backup/jobs";
import { buildSettingsEnvelope } from "@/lib/backup/settings";
import { SETTINGS_SECTIONS, type ApiKeyProvider, type SettingsSectionId, type SettingsSelection } from "@/lib/backup/types";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { BadRequest, fail, readJsonObject } from "@/lib/supabase/http";
import { configuredSupabase, publishTeamSettings, requireTeamRole, teamSettingsMeta } from "@/lib/supabase/team";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/team/settings → `{ meta }`: what the admin last published (null when nothing yet). */
export async function GET() {
  try {
    return NextResponse.json({ meta: await teamSettingsMeta() });
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST /api/team/settings SettingsSelection → `{ meta }`. Admins only. Builds a settings file
 * from this computer (the same builder as "Export settings…") and publishes it for the team.
 * A secret section (API keys, Supabase project) needs a passphrase of at least 10 characters,
 * which the admin shares with teammates outside RanknestAI.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = await readJsonObject(req);
    const known = new Set(SETTINGS_SECTIONS.map((s) => s.id));
    const sections = Array.isArray(body.sections) ? body.sections : null;
    if (!sections || !sections.length || !sections.every((s): s is SettingsSectionId => typeof s === "string" && known.has(s as SettingsSectionId))) {
      throw new BadRequest("Pick at least one section to publish.");
    }
    const secret = sections.some((id) => SETTINGS_SECTIONS.find((s) => s.id === id)?.secret);
    const passphrase = typeof body.passphrase === "string" ? body.passphrase : undefined;
    if (secret && (!passphrase || passphrase.length < 10)) {
      throw new BackupError("passphrase_required", "Choose a passphrase of at least 10 characters — this file includes secret sections.");
    }
    // Before building anything: only an admin may publish.
    await requireTeamRole(await configuredSupabase(), "admin");
    const client = body.client && typeof body.client === "object" && !Array.isArray(body.client) ? body.client : null;
    const selection: SettingsSelection = {
      sections: [...new Set(sections)],
      ...(Array.isArray(body.providers) ? { providers: body.providers as ApiKeyProvider[] } : {}),
      ...(passphrase ? { passphrase } : {}),
      ...(client ? { client: client as Record<string, string> } : {}),
      ...(typeof body.label === "string" && body.label.trim() ? { label: body.label.trim().slice(0, 120) } : {}),
    };
    const envelope = await buildSettingsEnvelope(selection);
    return NextResponse.json({ meta: await publishTeamSettings(envelope) });
  } catch (err) {
    return fail(err);
  }
}
