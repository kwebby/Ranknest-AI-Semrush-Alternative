import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { askLauncher, LauncherError, type LauncherStatus } from "@/lib/launcher";

/**
 * What the Settings pages ask of the launcher (lib/launcher.ts).
 *
 *   GET  /api/launcher          { runId, dataDir, custom, crawler }
 *   GET  /api/launcher?log=1    { log }  the end of the launcher's log
 *   POST /api/launcher          { action: "restore", stagingId }  stop, swap in a prepared restore, start again
 *                               { action: "crawler-install" }     install or repair the optional crawler
 *                               { action: "crawler-remove" }      stop it and delete its folder
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function refused(err: unknown): NextResponse {
  const known = err instanceof LauncherError;
  return NextResponse.json({ error: known ? err.message : "That didn't work. Try again." }, { status: known ? err.status : 500, ...NO_STORE });
}

export async function GET(req: Request) {
  try {
    if (new URL(req.url).searchParams.get("log") === "1") return NextResponse.json(await askLauncher<{ log: string }>("/log"), NO_STORE);
    return NextResponse.json(await askLauncher<LauncherStatus>("/status"), NO_STORE);
  } catch (err) {
    return refused(err);
  }
}

export async function POST(req: Request) {
  const refusal = refuseCrossSite(req);
  if (refusal) return refusal;
  const body = (await req.json().catch(() => null)) as { action?: unknown; stagingId?: unknown } | null;
  try {
    switch (body?.action) {
      case "restore":
        if (typeof body.stagingId !== "string") break;
        return NextResponse.json(await askLauncher("/restore", { stagingId: body.stagingId }), NO_STORE);
      case "crawler-install":
        return NextResponse.json(await askLauncher("/crawler/install", {}), NO_STORE);
      case "crawler-remove":
        return NextResponse.json(await askLauncher("/crawler/remove", {}, 120_000), NO_STORE);
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400, ...NO_STORE });
  } catch (err) {
    return refused(err);
  }
}
