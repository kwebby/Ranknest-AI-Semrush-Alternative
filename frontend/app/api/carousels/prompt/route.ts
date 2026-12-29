import { type NextRequest, NextResponse } from "next/server";
import { getCarousel } from "@/lib/carousels/store";
import { ATTACHED_IMAGE_TOKEN, buildSlideImagePrompt } from "@/lib/carousels/script";
import { DEFAULT_STYLE_PROMPT } from "@/lib/carousels/style";
import { builtInTemplate } from "@/lib/carousels/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PreviewPromptBody = {
  id?: unknown;
  slideIndex?: unknown;
  /** The slide, by its id. Its prompt is made for wherever it is now, so `slideIndex` can be out of date. */
  slideId?: unknown;
  /** Draft copy from the editor — falls back to what's saved on the slide. */
  headline?: string;
  body?: string;
  visual?: string;
  hasImage?: boolean;
};

/**
 * POST /api/carousels/prompt { id, slideIndex, slideId?, headline?, body?, visual?, hasImage? }
 *   → { prompt, token, hasImage }, or 409 slide_changed when the slide `slideId` names is gone
 *
 * Rebuilds the gpt-image-2 prompt for one slide WITHOUT generating anything, so the
 * "edit prompt" panel can show exactly what will be sent (and the user can then paste it
 * back as a custom prompt on POST /api/carousels/image). `token` is echoed so the UI can
 * tell the user how to reference their attached photo in a hand-written prompt.
 */
export async function POST(req: NextRequest) {
  let body: PreviewPromptBody = {};
  try {
    body = (await req.json()) as PreviewPromptBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const doc = await getCarousel(String(body.id ?? ""));
  if (!doc) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const named = typeof body.slideId === "string" && body.slideId !== "";
  const slideIndex = named ? doc.slides.findIndex((s) => s.id === body.slideId) : Number(body.slideIndex);
  const slide = doc.slides[slideIndex];
  if (!slide && named) {
    return NextResponse.json({ error: "slide_changed", message: "This slide isn't in the carousel any more." }, { status: 409 });
  }
  if (!slide) return NextResponse.json({ error: "bad_slide" }, { status: 400 });

  const headline = body.headline ?? slide.headline;
  const copy = body.body ?? slide.body;
  const visual = body.visual ?? slide.visual;
  const hasImage = body.hasImage ?? !!slide.refImage;

  const preset = builtInTemplate(doc.presetId);
  const coverStyle = doc.source?.styleOverride?.trim() || preset?.imagePrompt || DEFAULT_STYLE_PROMPT;
  const style =
    (slide.role === "body" && (doc.source?.bodyStyleOverride?.trim() || preset?.bodyPrompt?.trim())) || coverStyle;

  const prompt = buildSlideImagePrompt({
    style,
    role: slide.role,
    headline,
    body: copy,
    visual,
    brand: doc.brand,
    credit: doc.credit,
    ratio: doc.ratio,
    index: slideIndex,
    total: doc.slides.length,
    attachImage: hasImage,
  });

  return NextResponse.json({ prompt, token: ATTACHED_IMAGE_TOKEN, hasImage });
}
