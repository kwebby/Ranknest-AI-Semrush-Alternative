import { type NextRequest, NextResponse } from "next/server";
import { forgetGone, type WaitingImage } from "@/lib/ai/paid-images";
import { getProject } from "@/lib/thumbs/projects-store";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { recordThumb } from "@/lib/brain/activity";
import { brainScopeOf } from "@/lib/brain/scope";
import { thumbAnswer, thumbError } from "@/lib/thumbs/answer";
import { makeThumbs, thumbArrival, thumbRunOf, waitingThumbs } from "@/lib/thumbs/paint";
import { imageConfigured } from "@/lib/ai/image";
import { NOT_APPROVED, approves, priceWords } from "@/lib/thumbs/price";
import { MAX_VARIATIONS, type ThumbSpec } from "@/lib/thumbs/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Three high-quality gpt-image-2 renders, sequentially. This is genuinely slow.
export const maxDuration = 800;

/**
 * GET /api/thumbs/generate?id=<project>[&price=<images>&model=…&quality=…]
 *   → { making, waiting: [{ token, state, message, at }, …] | null, price? }
 *
 * `making` says whether its images are being made now, by any window or by AI chat. `waiting` is what's
 * waiting for someone: images that are paid for but not saved, and requests that may have been charged
 * for. It's null when that can't be read. With `price`, `price` is what that many images cost, worded as
 * the price question says it. This costs nothing.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = q.get("id") ?? "";
  const images = Math.round(Number(q.get("price")));
  const model = q.get("model") ?? "";
  const price = images >= 1 && images <= MAX_VARIATIONS && model ? await priceWords({ images, model, quality: q.get("quality") }) : undefined;
  await forgetGone();
  let waiting: WaitingImage[] | null = null;
  try {
    waiting = waitingThumbs(id);
  } catch {
    /* it's been logged */
  }
  return NextResponse.json({ making: id ? thumbRunOf(id) !== null : false, waiting: id ? waiting : [], ...(price ? { price } : {}) }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/thumbs/generate { id?, spec, count?, approved, tryAgain? } → save the spec, make N variations,
 * and save each one as it's made (lib/thumbs/paint, which AI chat uses too).
 *
 * `approved` is { images, model } from the price question, and has to be for exactly this job: without
 * it, the answer is 409 not_approved and nothing is saved or paid for.
 *
 * An identical request joins the one that's already running (`joined`), and nothing more is paid. A
 * different one for the same thumbnail is refused: 409 already_generating, with the `projectId` to look at.
 * After 409 maybe_charged or image_lost, only a person may ask again: sending its `token` back as
 * `tryAgain` is their yes. Every refusal has a `message` to show.
 *
 * Runs inline rather than as a background job: the wizard has nowhere else to go while it
 * waits. If the page is closed, the run still finishes, and its images are there when it's opened again.
 */
export async function POST(req: NextRequest) {
  const arrival = thumbArrival();
  let started: ReturnType<typeof makeThumbs>;
  try {
    if (!(await imageConfigured())) {
      return NextResponse.json(
        {
          error: "openai_key_missing",
          detail: "No OPENAI_API_KEY is set in this installation.",
          note: "Add your OpenAI API key in Settings to generate thumbnails.",
        },
        { status: 400 },
      );
    }

    const body = (await req.json().catch(() => null)) as {
      id?: string;
      spec?: ThumbSpec;
      count?: number;
      approved?: unknown;
      tryAgain?: unknown;
    } | null;
    if (!body?.spec) return NextResponse.json({ error: "spec_required" }, { status: 400 });
    const count = Math.min(Math.max(Math.round(Number(body.count ?? 3)) || 1, 1), MAX_VARIATIONS);
    if (!approves(body.approved, count, body.spec.modelId)) {
      return NextResponse.json({ error: "not_approved", message: NOT_APPROVED }, { status: 409 });
    }
    // The property selected now is the Brain this thumbnail belongs to. Read here, inside the
    // request — the renders take minutes.
    const site = await selectedPropertyFromCookie();

    started = makeThumbs({
      projectId: typeof body.id === "string" && body.id ? body.id : null,
      site,
      spec: body.spec,
      count,
      by: "page",
      ended: arrival.ended,
      tryAgain: typeof body.tryAgain === "string" ? body.tryAgain : null,
      onMade: async ({ projectId, site: property }) => {
        const project = await getProject(projectId);
        if (!project) return;
        recordThumb({ id: project.id, title: project.title, spec: project.spec, variants: project.variants.length }, brainScopeOf(property), property);
      },
    });
  } catch (err) {
    return thumbError(err);
  } finally {
    arrival.leave();
  }

  try {
    return await thumbAnswer(await started.run.done, started.joined);
  } catch (err) {
    return thumbError(err, started.run.projectId);
  }
}
