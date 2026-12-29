import { type NextRequest, NextResponse } from "next/server";
import { renderSlideRefusal } from "@/lib/carousels/refused";
import { RenderSlideError, deleteKeptImage, saveKeptImage } from "@/lib/carousels/render";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/carousels/kept { id, slideId, token, action: "save", replace? } → { url, slide, doc }
 * POST /api/carousels/kept { id, slideId, token, action: "delete" } → { ok: true }
 *
 * Saves an image that's already paid for on its slide, or deletes it (or a warning that a request may
 * have been charged for). It never pays for anything, and it only works for the slide it was made for.
 * `token` is from GET /api/carousels/image.
 *
 * 409 newer_image means the slide has been given another image since. `current` says which, and sending
 * it back as `replace` replaces it. Every error has a `message` to show.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { id?: unknown; slideId?: unknown; token?: unknown; action?: unknown; replace?: unknown } | null;
  const { id, slideId, token, action, replace } = body ?? {};
  if (typeof id !== "string" || typeof slideId !== "string" || typeof token !== "string" || (action !== "save" && action !== "delete")) {
    return NextResponse.json({ error: "missing_fields", message: "That request wasn't complete, so nothing was changed." }, { status: 400 });
  }
  try {
    if (action === "delete") {
      await deleteKeptImage(id, slideId, token);
      return NextResponse.json({ ok: true });
    }
    const { url, slide, doc } = await saveKeptImage(id, slideId, token, typeof replace === "string" ? replace : null);
    return NextResponse.json({ url, slide, doc });
  } catch (err) {
    if (err instanceof RenderSlideError) return renderSlideRefusal(err);
    console.error("[carousels] couldn't change a kept image:", String((err as Error)?.message ?? err).slice(0, 200));
    return NextResponse.json({ error: "save_failed", message: "That didn't work, so nothing was changed. Nothing was paid for. Try again." }, { status: 500 });
  }
}
