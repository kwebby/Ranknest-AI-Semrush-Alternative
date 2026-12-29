/**
 * GET  /api/brain/prefs → { paused }
 * POST /api/brain/prefs { paused: boolean } → { paused }
 *
 * "Pause remembering": while paused, nothing new is recorded — no tool calls, searches, chats
 * or runs. What is already remembered stays, and chat still uses it; forget it from the Brain
 * page if that is what the user wants.
 */

import { type NextRequest, NextResponse } from "next/server";
import { forgetPausedCache } from "@/lib/brain/ingest";
import { getBrainPref, setBrainPref } from "@/lib/brain/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const paused = (await getBrainPref("paused").catch(() => null)) === true;
  return NextResponse.json({ paused });
}

export async function POST(req: NextRequest) {
  let body: { paused?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (typeof body.paused !== "boolean") return NextResponse.json({ error: "paused must be a boolean" }, { status: 400 });
  try {
    await setBrainPref("paused", body.paused);
    forgetPausedCache();
    return NextResponse.json({ paused: body.paused });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 503 });
  }
}
