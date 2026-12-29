import { type NextRequest, NextResponse } from "next/server";
import { imageConfigured } from "@/lib/ai/image";
import { forgetGone } from "@/lib/ai/paid-images";
import { RenderSlideError, renderCarouselSlide, slidesBeingPainted, waitingSlides } from "@/lib/carousels/render";
import { NOT_APPROVED, approvesImage, imageApprovalFor, imagePriceWords } from "@/lib/carousels/price";
import { renderSlideRefusal } from "@/lib/carousels/refused";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RenderSlideBody = {
  id?: unknown;
  slideIndex?: unknown;
  /** A hand-edited prompt that replaces the generated one. */
  prompt?: string;
  /** Pass false to stop the previous slide being used as a style reference. */
  referencePrevious?: boolean;
  /** The slide, by its id. It's painted wherever it is now, so `slideIndex` can be out of date. */
  slideId?: unknown;
  /** Don't pay if the saved slide already has an image: answer with that one. */
  onlyIfMissing?: unknown;
  /** With `onlyIfMissing`: the image that shows the slide's old text, which counts as missing. */
  replaceImage?: unknown;
  /** The person's yes to paying again: the `token` that came with maybe_charged or image_lost. */
  tryAgain?: unknown;
  /** The yes to the price question: the model and quality it was asked with (lib/carousels/price). */
  approved?: unknown;
};

/**
 * GET /api/carousels/image?id=<the carousel's full id> → { painting: [slide id, …], waiting: [{ token, slide, state, message, at }, …] | null }
 *
 * `painting` is the slides being painted now, by any window or by AI chat. `waiting` is what's waiting
 * for someone: images that are paid for but not saved, and requests that may have been charged for. It's
 * null when that can't be read. This costs nothing.
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  // ?price=N: what N of this carousel's images cost, as its price question says. Free.
  const n = Number(req.nextUrl.searchParams.get("price"));
  const asked = Number.isInteger(n) && n >= 1 && n <= 30 ? await imageApprovalFor(id).catch(() => null) : null;
  const price = asked ? await imagePriceWords(asked, n).catch(() => null) : null;
  await forgetGone();
  let waiting: ReturnType<typeof waitingSlides> | null = null;
  try {
    waiting = waitingSlides(id);
  } catch {
    /* it's been logged */
  }
  return NextResponse.json({ painting: slidesBeingPainted(id), waiting, ...(asked && price ? { price, approval: asked } : {}) }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/carousels/image { id, slideIndex, slideId?, prompt?, referencePrevious?, onlyIfMissing?, replaceImage?, tryAgain?, approved }
 *   → { url, slide, doc, already?, kept? }
 *
 * `approved` is the yes to the price question, { model, quality }, which GET ?id=…&price=N answers. When
 * it doesn't match the carousel's image model and quality now, it's 409 not_approved and nothing is spent.
 *
 * `already` means nothing was paid for, because the image had already been made. With `kept`, it had
 * been paid for before, but was only saved now. These errors also come with a `message` to show:
 *   409 already_generating   the slide is being painted now; nothing new was started or paid for
 *   409 slide_changed        the slide is gone; nothing was made or paid for
 *   409 not_added            the image was made, but its slide went meanwhile; its file is kept
 *   500 save_failed          the image was made but not saved; trying again uses it without paying
 *   502 maybe_charged        it ended without an image, and may have been charged for
 *   409 maybe_charged        an earlier request may have been charged for; nothing new was started
 *   409 image_lost           an image was paid for, but can't be recovered; nothing new was started
 * After maybe_charged or image_lost, only a person may ask again: sending the `token` back as `tryAgain`
 * is their yes. Any other code is one of lib/ai/paid-images' refusals: nothing was started or paid for.
 *
 * Renders ONE slide with gpt-image-2 and writes the result back into the document.
 * Slides are generated one request at a time (not as a batch) so the user watches the
 * carousel fill in and can re-roll a single slide without redoing the rest. The painting
 * itself lives in lib/carousels/render, which AI chat's create_carousel calls too.
 *
 * Same-site JSON only (lib/http/sameOrigin): every slide spends the user's image credits, and
 * a carousel is found by its short #seq too, so a page on another site could otherwise post
 * `{"id":"1","slideIndex":0}` as text/plain and paint slides on the user's key. The Carousels
 * page already sends `Content-Type: application/json`.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  if (!(await imageConfigured())) {
    return NextResponse.json({ error: "openai_key_missing" }, { status: 400 });
  }

  let body: RenderSlideBody = {};
  try {
    body = (await req.json()) as RenderSlideBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // The price question comes first: without a yes to it, for this carousel's model and quality, nothing is
  // painted or paid for. A carousel that isn't there is left to renderCarouselSlide to say so (it's free).
  let priced: Awaited<ReturnType<typeof imageApprovalFor>>;
  try {
    priced = await imageApprovalFor(String(body.id ?? ""));
  } catch {
    return NextResponse.json({ error: "cannot_check", message: "RanknestAI couldn't read this carousel, so nothing was started or paid for. Try again." }, { status: 503 });
  }
  if (priced && !approvesImage(body.approved, priced)) return NextResponse.json({ error: "not_approved", message: NOT_APPROVED }, { status: 409 });

  try {
    const { url, slide, doc, already, kept } = await renderCarouselSlide(String(body.id ?? ""), Number(body.slideIndex), {
      prompt: body.prompt,
      referencePrevious: body.referencePrevious,
      slideId: typeof body.slideId === "string" ? body.slideId : undefined,
      onlyIfMissing: body.onlyIfMissing === true,
      replaceImage: typeof body.replaceImage === "string" ? body.replaceImage : undefined,
      tryAgain: typeof body.tryAgain === "string" ? body.tryAgain : undefined,
    });
    // The carousel as saved with the new image: the editor merges it in (and takes its updatedAt)
    // rather than guessing what else changed while the slide was painted.
    return NextResponse.json({ url, slide, doc, ...(already ? { already } : {}), ...(kept ? { kept } : {}) });
  } catch (err) {
    if (err instanceof RenderSlideError) return renderSlideRefusal(err);
    return NextResponse.json({ error: (err as Error).message || "image_failed" }, { status: 502 });
  }
}
