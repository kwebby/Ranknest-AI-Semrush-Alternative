/**
 * Making the image for one repurposed social post: the brand it wears, the model call, the fit to
 * the platform's exact size, and where the file is kept.
 *
 * One function for both callers — POST /api/flow/image (AI Flow's "Create image" card, after the
 * user saw the prompt and the cost) and AI chat's flow_images (after its spend card) — so a post
 * image is the same thing whoever asked for it:
 *  1. the size comes from lib/flow/socialImages (IMAGE_SPECS); the model is asked for that ratio, or
 *     the nearest one it takes (planImage), and the result is cropped or padded to the exact pixels
 *     (lib/flow/raster fitImage);
 *  2. the brand is one of the user's ready Brand Voices or their Settings → Report branding kit,
 *     never a new brand store; its logo goes to the model as a reference image when the model takes
 *     one (an SVG is rasterised by sharp, or left out when sharp cannot load);
 *  3. the file lands in the Thumb AI store (<data>/thumb-files/flow/, served by /api/thumbs/file,
 *     which is how the canvas shows it and how Storage & cleanup sees it in use), and a copy is
 *     registered in the Library (kind image, origin flow) so the user keeps what they paid for even
 *     if the canvas is closed before it saves. The model's own un-fitted file is deleted once the
 *     fitted one exists.
 *
 * The prompt is the user's (as the card showed it, perhaps edited): it is clipped, never rebuilt.
 * The image clients take no abort signal, so a call runs to the end once started; batches stop
 * between images.
 *
 * Server-only.
 */

import { PLATFORM_LABEL, type Platform } from "./socialFormats";
import {
  fileSizeWords,
  imageSpec,
  NO_BRAND,
  planImage,
  PROMPT_MAX,
  type ImageBrandOption,
  type ImageModelCaps,
  type PostImage,
} from "./socialImages";
import { EXT_OF, fitImage, imageSize, loadSharp, MIME_OF } from "./raster";
import type { PaidFor, PaidRefusalCode } from "@/lib/ai/paid-images";

export class PostImageError extends Error {
  constructor(
    readonly code: "bad_spec" | "no_prompt" | "model_unknown" | "key_missing" | "generation_failed" | "unreadable" | PaidRefusalCode,
    message: string,
    readonly status = 400,
    /** A paid image that may have been charged for, or is kept: sending it back as `tryAgain` is the user's yes. */
    readonly token?: string,
  ) {
    super(message);
  }
}

export interface PostImageRequest {
  /** The property the flow belongs to (the header picker's): the Library files the image under its Brain. */
  property: string | null;
  flowId?: string | null;
  nodeId?: string | null;
  /** The post's title, for the Library entry. */
  title: string;
  platform: Platform;
  formatId?: string | null;
  specId: string;
  modelId: string;
  quality?: string | null;
  /** The prompt as the user approved it. */
  prompt: string;
  /** An ImageBrandOption id: "brand:<property>", "kit" or "none". */
  brand: string;
  style: string;
  /** Attach the brand's logo as a reference image (when it has one and the model takes references). */
  logo: boolean;
  /** The user wrote (or changed) the prompt themselves: a Redo keeps it instead of rebuilding. */
  promptEdited?: boolean;
  /** The user's yes to paying again, after being told an earlier image may have been charged for: its token. */
  tryAgain?: string | null;
}

type ModelListing = { models: (ImageModelCaps & { maxN?: number })[]; openaiConfigured: boolean; openrouterConfigured: boolean };

/** Everything outside this module the image needs — the real ones by default, stubs in tests. */
export interface PostImageDeps {
  listImageModels(): Promise<ModelListing>;
  generateOpenAI(opts: { prompt: string; size: string; n: number; store: "thumb"; quality: "low" | "medium" | "high"; references?: string[] }, paid?: PaidFor): Promise<{ urls: string[] }>;
  generateOpenRouter(opts: { model: string; prompt: string; references?: string[]; aspectRatio?: string; n: number; maxReferences?: number; quality?: string; outputFormat?: string }, paid?: PaidFor): Promise<{ urls: string[] }>;
  readImage(ref: string): Promise<{ buf: Buffer; mime: string } | null>;
  saveFile(buf: Buffer, opts: { fileName: string; type: string; subdir: string }): Promise<{ name: string; url: string }>;
  deleteFile(name: string): Promise<boolean>;
  registerLibrary(input: {
    buf: Buffer;
    fileName: string;
    mime: string;
    title: string;
    property: string | null;
    flowId: string | null;
    meta: Record<string, unknown>;
  }): Promise<{ id: string } | null>;
  brandLogo(brandId: string): Promise<string | null>;
  now(): Date;
}

const THUMB_URL_RE = /\/api\/thumbs\/file\?name=([^&]+)/;

export const REAL_POST_IMAGE_DEPS: PostImageDeps = {
  async listImageModels() {
    return (await import("@/lib/ai/image-models")).listImageModels({ referenceOnly: false });
  },
  async generateOpenAI(opts, paid) {
    return (await import("@/lib/ai/image")).generateImages(opts, paid);
  },
  async generateOpenRouter(opts, paid) {
    return (await import("@/lib/ai/image-openrouter")).generateOpenRouterImages(opts, paid);
  },
  async readImage(ref) {
    return (await import("@/lib/carousels/files")).resolveImage(ref);
  },
  async saveFile(buf, opts) {
    return (await import("@/lib/thumbs/files")).saveThumbFile(buf, opts);
  },
  async deleteFile(name) {
    return (await import("@/lib/thumbs/files")).deleteThumbFile(name);
  },
  async registerLibrary(input) {
    const { registerLibraryFile } = await import("@/lib/library/store");
    const saved = await registerLibraryFile({
      buf: input.buf,
      fileName: input.fileName,
      mime: input.mime,
      kind: "image",
      title: input.title,
      origin: "flow",
      sourceKind: input.flowId ? "flow" : null,
      sourceId: input.flowId,
      // A raw property is folded into its Brain by the Library; none: the selected one.
      scope: input.property ?? undefined,
      property: input.property,
      meta: input.meta,
    });
    return { id: saved.id };
  },
  brandLogo: brandLogoRef,
  now: () => new Date(),
};

/* ───────────────────────────── brands ───────────────────────────── */

const HEX_RE = /^#[0-9a-f]{6}$/i;
const hexes = (colors: readonly unknown[] | null | undefined): string[] =>
  (colors ?? []).filter((c): c is string => typeof c === "string" && HEX_RE.test(c)).map((c) => c.toLowerCase()).slice(0, 5);
/** A path on this app: the only kind of logo the card previews. */
const sameOrigin = (url: string | null | undefined): string | null => (typeof url === "string" && /^\/(?![/\\])[^\s"'<>\\]{0,499}$/.test(url) ? url : null);
const line = (s: unknown, max: number): string => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * The brands a post image can wear, and the one it starts with: the selected property's Brand Voice
 * when it is ready, the user's Report branding kit when they made one (their own brand, for any
 * property), and "No brand". Default: the property's Brand Voice, else the kit, else none.
 */
export async function imageBrands(property: string | null): Promise<{ options: ImageBrandOption[]; default: string }> {
  const options: ImageBrandOption[] = [];
  try {
    const { listBrains } = await import("@/lib/brand/store");
    for (const b of await listBrains()) {
      // This property's Brand Voice only: the header picker decides whose work this is, and another
      // client's brand on this property's post is not a choice the card should offer.
      if (b.status !== "ready" || !b.property || b.property !== property) continue;
      options.push({
        id: `brand:${b.property}`,
        label: line(b.name || b.property, 80),
        detail: b.oneLiner ? line(b.oneLiner, 160) : "Brand Voice",
        colors: hexes(b.swatch),
        font: b.font ? line(b.font, 60) : null,
        tone: (b.tone ?? []).map((t) => line(t, 30)).filter(Boolean).slice(0, 3),
        hasLogo: !!b.logoUrl,
        logoPreview: sameOrigin(b.logoUrl),
      });
    }
  } catch {
    /* no database: the kit and "No brand" are still offered */
  }
  try {
    const [{ getReportBrandKit }, { kitIsSet, reportFont }] = await Promise.all([import("@/lib/reports/brand/store"), import("@/lib/reports/brand/types")]);
    const kit = await getReportBrandKit();
    if (kitIsSet(kit)) {
      options.push({
        id: "kit",
        label: line(kit.name || "My brand", 80),
        detail: "Settings → Report branding",
        colors: hexes(kit.colors),
        font: reportFont(kit.headingFont)?.family ?? null,
        tone: [],
        hasLogo: !!kit.logo,
        logoPreview: kit.logo ? `/api/reports/brand/logo?file=${encodeURIComponent(kit.logo.file)}` : null,
      });
    }
  } catch {
    /* the kit is optional */
  }
  options.push(NO_BRAND);
  const own = property ? `brand:${property}` : "";
  const preferred = options.find((o) => o.id === own) ?? options.find((o) => o.id === "kit") ?? NO_BRAND;
  return { options, default: preferred.id };
}

/** The brand's logo as an image reference (a URL resolveImage reads, or a data: URI), or null. */
export async function brandLogoRef(brandId: string): Promise<string | null> {
  if (brandId === "kit") {
    const { getReportBrandKit, reportLogoDataUri } = await import("@/lib/reports/brand/store");
    const kit = await getReportBrandKit().catch(() => null);
    return kit?.logo ? reportLogoDataUri(kit.logo).catch(() => null) : null;
  }
  if (brandId.startsWith("brand:")) {
    const { getBrain } = await import("@/lib/brand/store");
    const brain = await getBrain(brandId.slice("brand:".length)).catch(() => null);
    return brain?.status === "ready" ? (brain.logoUrl ?? null) : null;
  }
  return null;
}

/**
 * A logo the image APIs accept (PNG, JPEG or WebP, as a data: URI): an SVG is rasterised with sharp
 * when it loads; otherwise null and the image is made without it.
 */
async function logoReference(deps: PostImageDeps, brandId: string): Promise<string | null> {
  const ref = await deps.brandLogo(brandId).catch(() => null);
  if (!ref) return null;
  const img = await deps.readImage(ref).catch(() => null);
  if (!img?.buf.length) return null;
  const mime = img.mime.toLowerCase();
  if (/^image\/(png|jpe?g|webp)$/.test(mime)) return `data:${mime};base64,${img.buf.toString("base64")}`;
  if (mime.includes("svg")) {
    const sharp = await loadSharp();
    if (!sharp) return null;
    try {
      const png = await (sharp(img.buf, { density: 300 }) as unknown as { png(): { toBuffer(): Promise<Buffer> } }).png().toBuffer();
      return `data:image/png;base64,${png.toString("base64")}`;
    } catch {
      return null;
    }
  }
  return null;
}

/* ───────────────────────────── one image ───────────────────────────── */

/** A model or provider error in words the user can read (the useful half is often late in it). */
const errorWords = (err: unknown): string => line((err as Error)?.message ?? err, 400) || "the image model returned nothing";

export interface PostImageResult {
  image: PostImage;
  /** The logo was asked for but could not be attached (an SVG with no sharp, a logo that would not load). */
  logoSkipped: boolean;
}

/** The images being made now, by post and request: the same one asked for again joins it (lib/ai/paid-images). */
const making = (): Map<string, Promise<PostImageResult>> => {
  const g = globalThis as typeof globalThis & { __ranknestFlowImages?: Map<string, Promise<PostImageResult>> };
  return (g.__ranknestFlowImages ??= new Map());
};

/**
 * One post's image. The same image asked for again for the same post while it's being made joins it,
 * so it's paid for once, saved once and both get it. Nothing is awaited between the check and the start.
 */
export function createPostImage(req: PostImageRequest, deps: PostImageDeps = REAL_POST_IMAGE_DEPS): Promise<PostImageResult> {
  if (!req.flowId || !req.nodeId) return makePostImage(req, deps);
  const key = JSON.stringify([req.flowId, req.nodeId, req.property, req.platform, req.specId, req.modelId, req.quality ?? null, String(req.prompt ?? "").trim(), req.brand, req.style, !!req.logo]);
  const running = making();
  const already = running.get(key);
  if (already) return already;
  const job = makePostImage(req, deps);
  running.set(key, job);
  const done = () => {
    if (running.get(key) === job) running.delete(key);
  };
  job.then(done, done);
  return job;
}

async function makePostImage(req: PostImageRequest, deps: PostImageDeps): Promise<PostImageResult> {
  // Any of the platform's sizes: the card offers the format's, AI chat may name another of the platform's.
  const spec = imageSpec(req.specId);
  if (!spec || spec.platform !== req.platform) throw new PostImageError("bad_spec", "That size is not one this post's platform takes.");
  const prompt = String(req.prompt ?? "").replace(/\u0000/g, "").trim().slice(0, PROMPT_MAX);
  if (!prompt) throw new PostImageError("no_prompt", "The image needs a prompt.");

  const listing = await deps.listImageModels();
  const model = listing.models.find((m) => m.id === req.modelId);
  if (!model) throw new PostImageError("model_unknown", "That image model is not in the list any more. Pick another.");
  if (model.provider === "openai" ? !listing.openaiConfigured : !listing.openrouterConfigured) {
    throw new PostImageError("key_missing", model.provider === "openai" ? "Add your OpenAI API key in Settings → AI to create images." : "Add your OpenRouter API key in Settings → AI to use this model.");
  }

  const plan = planImage(spec, model);
  const wantsLogo = req.logo && req.brand !== "none" && model.maxReferences > 0;
  const logo = wantsLogo ? await logoReference(deps, req.brand) : null;
  const references = logo ? [logo] : [];

  // One record per post, so an image lost or interrupted on the way isn't paid for twice.
  const paid: PaidFor | undefined =
    req.flowId && req.nodeId ? { owner: { tool: "flow", id: req.flowId, slide: req.nodeId }, site: req.property, label: "an AI Flow post", tryAgain: req.tryAgain ?? null } : undefined;
  let made: { urls: string[] };
  try {
    if (model.provider === "openai") {
      const size = plan.genSize ?? { w: 1024, h: 1024 };
      const q = req.quality === "low" || req.quality === "medium" || req.quality === "high" ? req.quality : "medium";
      made = await deps.generateOpenAI({ prompt, size: `${size.w}x${size.h}`, n: 1, store: "thumb", quality: q, references }, paid);
    } else {
      made = await deps.generateOpenRouter({
        model: model.id,
        prompt,
        references,
        aspectRatio: plan.genRatio,
        n: 1,
        maxReferences: model.maxReferences,
        // Only a value the model takes: an unsupported enum is a 400.
        quality: req.quality && model.qualities.includes(req.quality) ? req.quality : undefined,
        // PNG wherever the model offers it: the pure-JS fit (Intel Mac and Windows builds, no sharp)
        // reads PNG only. A model that cannot is left to its default, and a JPEG/WebP is noted.
        outputFormat: model.outputFormats?.includes("png") ? "png" : undefined,
      }, paid);
    }
  } catch (err) {
    if (err instanceof Error && err.name === "PaidRefused") {
      const refused = err as Error & { code: PaidRefusalCode; token?: string; started?: boolean };
      throw new PostImageError(refused.code, refused.message, refused.started ? 502 : 409, refused.token);
    }
    throw new PostImageError("generation_failed", errorWords(err), 502);
  }
  const rawUrl = made.urls[0];
  if (!rawUrl) throw new PostImageError("generation_failed", "The image model returned no image.", 502);

  const rawName = THUMB_URL_RE.exec(rawUrl)?.[1] ? decodeURIComponent(THUMB_URL_RE.exec(rawUrl)![1]) : null;
  const raw = await deps.readImage(rawUrl).catch(() => null);
  if (!raw?.buf.length) throw new PostImageError("unreadable", "The made image could not be read back.", 502);
  // What the bytes are, not what the file is called: a provider can answer JPEG to a PNG request.
  const kind = imageSize(raw.buf);
  if (!kind) {
    if (rawName) await deps.deleteFile(rawName).catch(() => false);
    throw new PostImageError("unreadable", "The image model sent back something that is not an image.", 502);
  }
  const fitted = await fitImage(raw.buf, spec.w, spec.h, { maxBytes: spec.maxBytes });

  // Kept: the fitted frame, or — when nothing here could resize it — the model's own bytes, filed
  // under flow/ with their real extension so exports, Copy and Storage & cleanup see what it is.
  const native = fitted.fit === "native";
  const keep = native ? { buf: raw.buf, mime: MIME_OF[kind.type], ext: EXT_OF[kind.type] } : { buf: fitted.buf, mime: fitted.mime, ext: fitted.mime === "image/jpeg" ? "jpg" : "png" };
  const saved = await deps.saveFile(keep.buf, { fileName: `post.${keep.ext}`, type: keep.mime, subdir: "flow" });
  const url = saved.url;
  const bytes = keep.buf.length;
  const mime = keep.mime;
  const width = native ? kind.width : fitted.width;
  const height = native ? kind.height : fitted.height;
  // The model's own frame is only a step on the way: keep one file, not both.
  if (rawName) await deps.deleteFile(rawName).catch(() => false);

  const platformLabel = PLATFORM_LABEL[req.platform] ?? req.platform;
  const notes: string[] = [];
  if (native) {
    notes.push(
      `Kept as the model made it: a ${kind.type.toUpperCase()} at ${width}×${height}, not ${spec.w}×${spec.h}. This computer could not resize that file, so ${platformLabel} may crop it; Save, Copy and exports carry it as it is.`,
    );
  }
  if (spec.maxBytes && bytes > spec.maxBytes) notes.push(`${fileSizeWords(bytes)} is over ${platformLabel}'s ${fileSizeWords(spec.maxBytes)} limit for this size; it may be recompressed or refused.`);
  if (wantsLogo && !logo) notes.push("The brand's logo could not be attached, so the image was made without it.");

  let libraryId: string | null = null;
  try {
    const entry = await deps.registerLibrary({
      buf: keep.buf,
      fileName: `${platformLabel.toLowerCase()}-${spec.ratio.replace(":", "x")}.${keep.ext}`,
      mime,
      title: `${line(req.title || "Social post", 90)} — ${platformLabel} image`,
      property: req.property,
      flowId: req.flowId ?? null,
      meta: { platform: req.platform, size: spec.id, ratio: spec.ratio, w: width, h: height, model: model.id, node: req.nodeId ?? null },
    });
    libraryId = entry?.id ?? null;
  } catch {
    // The file is saved on the post either way; the Library is the second copy.
    libraryId = null;
  }

  return {
    image: {
      url,
      w: width,
      h: height,
      ratio: spec.ratio,
      specId: spec.id,
      platform: req.platform,
      mime,
      bytes,
      // What the made frame needed, measured on its real pixels (a model may not return the ratio asked).
      fit: fitted.fit,
      model: model.id,
      modelName: model.name,
      provider: model.provider,
      prompt,
      ...(req.promptEdited ? { promptEdited: true } : {}),
      brand: req.brand,
      style: req.style,
      libraryId,
      createdAt: deps.now().toISOString(),
      ...(notes.length ? { note: notes.join(" ") } : {}),
    },
    logoSkipped: wantsLogo && !logo,
  };
}
