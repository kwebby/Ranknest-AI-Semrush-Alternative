/**
 * GET    /api/gsc/auth/status → what Settings shows about the Google connection.
 * DELETE /api/gsc/auth/status → disconnect (drops the stored tokens).
 *
 * `liveConfigured` (are there credentials?) is deliberately separate from `connected`
 * (is there a usable token?) so the UI can tell "you haven't set up OAuth" apart from
 * "you set it up but never signed in".
 */

import { NextResponse } from "next/server";
import { clearTokens, credsSource, liveConfigured, readTokens } from "@/lib/gsc/store";
import { isConnected } from "@/lib/gsc/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const tokens = await readTokens();
  return NextResponse.json({
    liveConfigured: await liveConfigured(),
    credsSource: await credsSource(),
    connected: await isConnected(),
    email: tokens?.email ?? null,
  });
}

export async function DELETE() {
  await clearTokens();
  return NextResponse.json({ ok: true });
}
