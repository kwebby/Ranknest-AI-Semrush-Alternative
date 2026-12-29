/**
 * X Master profiles — the workspace each account lives in.
 *
 * GET    /api/x/profiles              list all (for the card grid)
 * GET    /api/x/profiles?property=…   one
 * POST   /api/x/profiles              create or patch (the wizard saves one step at a time)
 * DELETE /api/x/profiles?property=…   remove the profile and everything under it
 */

import { NextResponse } from "next/server";
import { listProfiles, getProfile, saveProfile, deleteProfile } from "@/lib/x/profiles";
import { failed, noDatabase } from "@/lib/x/http";
import { closePaid } from "@/lib/x/paid";
import { propertyFor } from "@/lib/x/store";
import { forgetXProfileBrain, recordXProfile } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (property) {
    const profile = await getProfile(property);
    return NextResponse.json({ profile });
  }
  return NextResponse.json({ profiles: await listProfiles() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> & {
    property?: string; handle?: string;
  };
  // A brand-new profile derives its namespace from the handle; every later save passes the
  // property back so renaming the profile can never orphan its indexed data.
  const handle = typeof body.handle === "string" ? body.handle.replace(/^@/, "").trim() : "";
  const property = body.property ?? (handle ? propertyFor(handle) : null);
  if (!property) {
    return NextResponse.json({ error: "property or handle required" }, { status: 400 });
  }

  const { property: _p, ...patch } = body;
  const profile = await saveProfile(property, patch as never);
  if (!profile) return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  recordXProfile(profile);
  return NextResponse.json({ profile });
}

export async function DELETE(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    // Paid work that's still running would be lost, or saved to a profile that isn't there any more.
    const ended = await closePaid(property);
    if (!ended) {
      return NextResponse.json(
        { error: "busy", message: "Something is still being made for this profile, so it wasn't deleted. Wait for it to finish, then try again." },
        { status: 409 },
      );
    }
    let deleted = false;
    try {
      await deleteProfile(property);
      deleted = true;
    } finally {
      await ended(deleted);
    }
    // The profile's Brain goes with it — everything in it was about this profile.
    forgetXProfileBrain(property);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
