import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { thumbRefusal } from "@/lib/thumbs/answer";
import { ThumbRefused, deleteKeptThumb, saveKeptThumb } from "@/lib/thumbs/paint";
import { getProject } from "@/lib/thumbs/projects-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/thumbs/kept { projectId, token, action: "save" } → { project }
 * POST /api/thumbs/kept { projectId, token, action: "delete" } → { ok: true }
 *
 * Saves an image that's already paid for as a variation, or deletes it (or a warning that a request may
 * have been charged for). It never pays for anything, never replaces a newer image, and only works for
 * the thumbnail it was made for. `token` is from GET /api/thumbs/generate. Every error has a `message`.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { projectId?: unknown; token?: unknown; action?: unknown } | null;
  const { projectId, token, action } = body ?? {};
  if (typeof projectId !== "string" || typeof token !== "string" || (action !== "save" && action !== "delete")) {
    return NextResponse.json({ error: "missing_fields", message: "That request wasn't complete, so nothing was changed." }, { status: 400 });
  }
  try {
    if (action === "delete") {
      await deleteKeptThumb(projectId, token);
      return NextResponse.json({ ok: true });
    }
    await saveKeptThumb(projectId, token);
    return NextResponse.json({ project: await getProject(projectId) });
  } catch (err) {
    if (err instanceof ThumbRefused) return thumbRefusal(err);
    console.error("[thumbs] couldn't change a kept image:", String((err as Error)?.message ?? err).slice(0, 200));
    return NextResponse.json({ error: "save_failed", message: "That didn't work, so nothing was changed. Nothing was paid for. Try again." }, { status: 500 });
  }
}
