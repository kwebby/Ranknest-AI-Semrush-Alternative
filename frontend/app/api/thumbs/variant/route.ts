import { type NextRequest, NextResponse } from "next/server";
import { thumbAnswer, thumbError } from "@/lib/thumbs/answer";
import { remakeThumb, thumbArrival } from "@/lib/thumbs/paint";
import { NOT_APPROVED, approves } from "@/lib/thumbs/price";
import type { ThumbSpec } from "@/lib/thumbs/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/thumbs/variant → regenerate ONE variant from an edited spec.
 *
 * This is the "customise" action. It replaces the variant in place and records where it
 * came from (`parent_id`), so the set keeps its shape rather than growing every time
 * someone nudges one image. If that variant has been given another image meanwhile, or has gone, the
 * new image is added as another one, so nothing that was paid for is lost.
 *
 * It shares its lock and its answers with POST /api/thumbs/generate.
 */
export async function POST(req: NextRequest) {
  const arrival = thumbArrival();
  let started: ReturnType<typeof remakeThumb>;
  try {
    const body = (await req.json().catch(() => null)) as {
      projectId?: string;
      variantId?: string;
      spec?: ThumbSpec;
      hint?: string;
      /** Free text from the Customise panel. */
      direction?: string;
      /** Extra references, e.g. the variant being customised. */
      references?: string[];
      /** The price question's yes: { images: 1, model }. */
      approved?: unknown;
      /** The person's yes to paying again: the `token` that came with maybe_charged or image_lost. */
      tryAgain?: unknown;
    } | null;

    if (!body?.projectId || !body?.variantId || !body?.spec) {
      return NextResponse.json({ error: "missing_fields" }, { status: 400 });
    }
    if (!approves(body.approved, 1, body.spec.modelId)) {
      return NextResponse.json({ error: "not_approved", message: NOT_APPROVED }, { status: 409 });
    }

    started = remakeThumb({
      projectId: body.projectId,
      variantId: body.variantId,
      spec: body.spec,
      by: "page",
      hint: body.hint,
      direction: body.direction,
      references: body.references,
      ended: arrival.ended,
      tryAgain: typeof body.tryAgain === "string" ? body.tryAgain : null,
    });
  } catch (err) {
    return thumbError(err);
  } finally {
    arrival.leave();
  }

  try {
    return await thumbAnswer(await started.run.done, started.joined);
  } catch (err) {
    return thumbError(err);
  }
}
