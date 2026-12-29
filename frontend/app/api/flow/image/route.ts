import { type NextRequest, NextResponse } from "next/server";
import { listImageModels } from "@/lib/ai/image-models";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { createPostImage, imageBrands, PostImageError } from "@/lib/flow/postImage";
import { attachImageToPost, dropUnusedPostImage, FLOW_ID_RE, imageInFlight, markImageInFlight, NODE_ID_RE, notePostImageFailure } from "@/lib/flow/postImageNode";
import { SOCIAL_PLATFORMS, type Platform } from "@/lib/flow/socialFormats";
import { defaultImageModel, imageSpec, IMAGE_STYLES, postImageOf, usableImageModels } from "@/lib/flow/socialImages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One image: a high-quality gpt-image-2 render can take a few minutes, plus the fit.
export const maxDuration = 420;

/**
 * GET /api/flow/image → what AI Flow's "Create image" card needs before anything is spent: the
 * image models the user can use (their provider key is set), the one it starts on, and the brands
 * a post image can wear (this property's Brand Voice, the Report branding kit, none). With no
 * property named, no Brand Voice is offered: the card would start on it, and spend with it. Reads only;
 * the OpenRouter catalogue is cached for a day.
 * GET /api/flow/image?flowId=…&nodeId=… → the saved post's { image, imageJob } and whether an image
 * for it is being made right now (inFlight): what a canvas reloaded mid-run watches — the image
 * landing, or the request never having reached the server.
 *
 * POST /api/flow/image (same-site JSON) → { image } for one post, made with the prompt the user
 * approved on the card (lib/flow/postImage createPostImage): the model's frame fitted to the
 * platform's exact size, kept in the data folder and a copy in the Library. With flowId + nodeId the
 * outcome is also written onto the saved post (lib/flow/postImageNode), so an image that was paid
 * for lands on its post even if the canvas was reloaded or left; a replaced image's file is removed
 * once nothing refers to it. It needs `approved: { model, quality }`, matching what the card priced:
 * without it, 409 not_approved and nothing is paid for. A refused paid image (lib/ai/paid-images)
 * answers its code and `token`; sending the token back as `tryAgain` is the user's yes to paying again.
 *
 * Both: a property that's named has to be the account's (lib/gsc/requestSite). POST's brand, when it's
 * a Brand Voice, has to be that same property's.
 */
export async function GET(req: NextRequest) {
  const flowId = req.nextUrl.searchParams.get("flowId");
  const nodeId = req.nextUrl.searchParams.get("nodeId");
  if (flowId || nodeId) {
    if (!flowId || !nodeId || !FLOW_ID_RE.test(flowId) || !NODE_ID_RE.test(nodeId)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
    const { getFlowNode } = await import("@/lib/flow/store");
    const found = await getFlowNode(flowId, nodeId).catch(() => null);
    if (!found?.node) return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    const data = (found.node as { data?: Record<string, unknown> }).data ?? {};
    return NextResponse.json({ image: postImageOf(data.image), imageJob: data.imageJob ?? null, inFlight: imageInFlight(flowId, nodeId) }, { headers: { "Cache-Control": "no-store" } });
  }

  const { property, refused } = await siteOrNone(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;
  const [listing, brands] = await Promise.all([listImageModels({ referenceOnly: false }), imageBrands(property)]);
  const models = usableImageModels(listing);
  const chosen = defaultImageModel(listing);
  return NextResponse.json(
    {
      models,
      defaultModel: chosen?.id ?? null,
      openaiConfigured: listing.openaiConfigured,
      openrouterConfigured: listing.openrouterConfigured,
      stale: listing.stale,
      brands: brands.options,
      defaultBrand: brands.default,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

type Body = {
  property?: unknown;
  flowId?: unknown;
  nodeId?: unknown;
  title?: unknown;
  platform?: unknown;
  formatId?: unknown;
  specId?: unknown;
  modelId?: unknown;
  quality?: unknown;
  prompt?: unknown;
  brand?: unknown;
  style?: unknown;
  logo?: unknown;
  promptEdited?: unknown;
  approved?: unknown;
  tryAgain?: unknown;
};

const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
/** Each id in the shape it really has — nothing path-like ("..", a leading or doubled "/") gets through. */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9._:-]{0,99})?$/;
const FORMAT_RE = /^[a-z][a-z0-9_]{0,39}$/;
const QUALITY_RE = /^[a-z0-9]{1,12}$/;
const BRAND_RE = /^(?:none|kit|brand:[^\s"'<>\\]{1,300})$/;
const match = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) && !v.includes("..") ? v : null);

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body) return NextResponse.json({ error: "bad_body" }, { status: 400 });
  const platform = str(body.platform, 20) as Platform;
  if (!SOCIAL_PLATFORMS.includes(platform)) return NextResponse.json({ error: "bad_platform", message: "That post has no platform an image can be made for." }, { status: 400 });
  const modelId = match(body.modelId, MODEL_RE);
  const specId = typeof body.specId === "string" && imageSpec(body.specId) ? body.specId : null;
  if (!modelId || !specId) return NextResponse.json({ error: "bad_request", message: "Pick a size and an image model." }, { status: 400 });
  // A size of another platform is a bad request whatever was approved (createPostImage says the same).
  if (imageSpec(specId)?.platform !== platform) return NextResponse.json({ error: "bad_spec", message: "That size is not one this post's platform takes." }, { status: 400 });
  const quality = match(body.quality, QUALITY_RE);
  const flowId = match(body.flowId, FLOW_ID_RE);
  const nodeId = match(body.nodeId, NODE_ID_RE);
  const style = typeof body.style === "string" && IMAGE_STYLES.some((s) => s.id === body.style) ? body.style : "editorial";

  const { property, refused: notTheirs } = await siteOrNone(body.property);
  if (notTheirs) return notTheirs;
  const brand = match(body.brand, BRAND_RE) ?? "none";
  if (brand.startsWith("brand:") && brand !== `brand:${property}`) {
    return NextResponse.json({ error: "site_mismatch", message: "That brand belongs to a different site from this post. Pick the brand again." }, { status: 400 });
  }
  // The card is the price question: only what it priced is made.
  const approved = body.approved as { model?: unknown; quality?: unknown } | null | undefined;
  if (!approved || typeof approved !== "object" || approved.model !== modelId || (approved.quality ?? null) !== quality) {
    return NextResponse.json(
      { error: "not_approved", message: "Nothing was made or paid for, because the price for this image wasn't approved. Press Create image to see the price." },
      { status: 409 },
    );
  }
  const done = flowId && nodeId ? markImageInFlight(flowId, nodeId) : () => undefined;
  try {
    const { image, logoSkipped } = await createPostImage({
      property,
      flowId,
      nodeId,
      title: str(body.title, 200),
      platform,
      formatId: match(body.formatId, FORMAT_RE),
      specId,
      modelId,
      quality,
      prompt: str(body.prompt, 8000),
      brand,
      style,
      logo: body.logo === true,
      promptEdited: body.promptEdited === true,
      tryAgain: typeof body.tryAgain === "string" && TOKEN_RE.test(body.tryAgain) ? body.tryAgain : null,
    });
    // Paid for: onto its saved post now, whatever happened to the canvas that asked.
    const placed = flowId && nodeId ? await attachImageToPost(flowId, nodeId, image).catch(() => null) : null;
    if (placed?.replaced) await dropUnusedPostImage(placed.replaced).catch(() => false);
    return NextResponse.json({ image, logoSkipped, attached: !!placed?.attached });
  } catch (err) {
    const known = err instanceof PostImageError;
    const message = known ? err.message : String((err as Error)?.message ?? err).slice(0, 400);
    // Said on the post too, so a canvas opened later shows why (with Try again), not a blank.
    if (flowId && nodeId && (!known || err.code === "generation_failed" || err.code === "unreadable" || !!err.token)) {
      await notePostImageFailure(flowId, nodeId, message, specId).catch(() => false);
    }
    return known ? NextResponse.json({ error: err.code, message, ...(err.token ? { token: err.token } : {}) }, { status: err.status }) : NextResponse.json({ error: "generation_failed", message }, { status: 502 });
  } finally {
    done();
  }
}
