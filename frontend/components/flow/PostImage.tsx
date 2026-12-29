"use client";

/**
 * Images on repurposed social posts, in AI Flow.
 *
 *  - PostImageBlock: what a post node shows — the image at its real ratio with Redo / Download /
 *    Copy / Remove, the "being made" placeholder, or the error with Try again.
 *  - CreateImageCard: the card that comes BEFORE anything is spent (always ask, every
 *    time). It names the model, the number of images, the price of one and the total; the brand
 *    (the selected property's Brand Voice by default), the style, each post's size and words; and
 *    each post's prompt in full, editable. Nothing is made until Create is pressed.
 *  - usePostImages: the runner. Images are made one at a time (a burst of image calls is the fastest
 *    way to a rate limit), each saved on its post the moment it exists, a failure kept on that post
 *    without stopping the rest, and Stop honoured between images — the one being made finishes,
 *    because the image clients cannot be cancelled and it is already paid for. Leaving the canvas
 *    stops the queue.
 *
 * Sizes, prompt and price come from lib/flow/socialImages, the same code AI chat's flow_images uses.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, Copy, Download, ImagePlus, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import {
  buildImagePrompt,
  DEFAULT_STYLE,
  defaultImageModel,
  fileSizeWords,
  IMAGE_STYLES,
  imageCost,
  imageFormatFor,
  imageQualities,
  imageSpec,
  planImage,
  postHeadline,
  postImageOf,
  postFormatId,
  postPlainText,
  settleImageJob,
  sizeWords,
  IN_FLIGHT_MS,
  isActiveImageJob,
  STOPPED_WHEN_LEFT,
  type ImageBrandOption,
  type InFlightImage,
  type ImageModelCaps,
  type PostImage,
  type TextMode,
} from "@/lib/flow/socialImages";
import { StatusMark } from "@/components/v2/StatusMark";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PLATFORM_LABEL, PlatformLogo, detectPlatform, type Platform } from "./social";
import { ask, type Answer } from "./ask";
import { useFlow } from "./context";
import { useModal } from "./useModal";
import type { FlowNode, FlowNodeData } from "./types";

/* ───────────────────────────── the post a node holds ───────────────────────────── */

export interface ImagePost {
  nodeId: string;
  title: string;
  markdown: string;
  platform: Platform;
  formatId: string | null;
  current: PostImage | null;
}

/** What a node shows while its image is waiting or being made, or after it failed. */
export interface ImageJobState {
  status: "queued" | "running" | "error";
  specId?: string;
  error?: string;
}

/** A social post node with text, on a platform that has image sizes; null for anything else. */
export function imagePostOf(node: Pick<FlowNode, "id" | "data"> | undefined | null): ImagePost | null {
  const data = node?.data;
  if (!data || data.kind !== "social" || !data.markdown?.trim() || data.status === "running") return null;
  // Its image is waiting or being made: not offered again until that is done.
  if (isActiveImageJob(data.imageJob)) return null;
  const platform = detectPlatform(data);
  const formatId = postFormatId(data);
  if (!platform || !imageFormatFor(formatId, platform)) return null;
  return { nodeId: node.id, title: data.title || data.formatName || "Social post", markdown: data.markdown, platform, formatId, current: postImageOf(data.image) };
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "post";
const imageFileName = (title: string, image: PostImage): string =>
  `${slug(title)}-${image.platform}-${image.ratio.replace(":", "x")}.${image.mime === "image/jpeg" ? "jpg" : "png"}`;

/* ───────────────────────────── copy: the words and the picture ───────────────────────────── */

async function toPngBlob(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png"))), "image/png"));
}

/**
 * Put the post on the clipboard as it is pasted into a platform: the text, and the image with it
 * when there is one (one clipboard item with both, so a composer that takes images gets the
 * picture). "text" when only the words could go (a browser that cannot copy images).
 */
export async function copyPost(markdown: string, image: PostImage | null): Promise<"both" | "text"> {
  const text = postPlainText(markdown);
  if (image && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const blob = await fetch(image.url).then((r) => {
        if (!r.ok) throw new Error("image");
        return r.blob();
      });
      const png = blob.type === "image/png" ? blob : await toPngBlob(blob);
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "image/png": png })]);
      return "both";
    } catch {
      /* fall back to the words alone */
    }
  }
  await navigator.clipboard.writeText(text);
  return "text";
}

/* ───────────────────────────── the node's image ───────────────────────────── */

const ICON_BTN =
  "nodrag inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-line2 px-2 text-[11px] font-medium text-ink2 hover:border-acc hover:text-ink [&_svg]:size-[13px] [&_svg]:shrink-0";

/** The preview box for `spec` inside a ~296px wide node, capped at 260px tall. */
function boxFor(w: number, h: number): { width: number; height: number } {
  const height = Math.min(260, Math.round((296 * h) / w));
  return { width: Math.round((height * w) / h), height };
}

export function PostImageBlock({ id, data }: { id: string; data: FlowNodeData }) {
  const flow = useFlow();
  const image = postImageOf(data.image);
  const job = (data.imageJob ?? null) as ImageJobState | null;
  const [copied, setCopied] = useState<"both" | "text" | "failed" | null>(null);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2400);
    return () => clearTimeout(t);
  }, [copied]);

  const pendingSpec = imageSpec(job?.specId) ?? (image ? imageSpec(image.specId) : null);

  if (job && job.status !== "error") {
    const box = pendingSpec ? boxFor(pendingSpec.w, pendingSpec.h) : { width: 296, height: 200 };
    return (
      <div className="shrink-0" role="status" aria-live="polite">
        <div
          style={{ width: box.width, height: box.height }}
          className="mx-auto flex max-w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-line2 bg-raise text-center text-[11px] text-ink2"
        >
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
          {job.status === "queued" ? "Waiting its turn…" : "Creating the image…"}
          {pendingSpec && <span className="text-ink3">{pendingSpec.ratio} · {pendingSpec.w}×{pendingSpec.h}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="shrink-0 space-y-1.5 empty:hidden">
      {job?.status === "error" && (
        <div role="alert" className="flex items-start gap-2 rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 text-ink">
          <StatusMark tone="bad" wrap className="flex-1">
            The image wasn&apos;t made: {job.error || "the image model failed"}
          </StatusMark>
          {flow.createImage && (
            <button type="button" onClick={() => flow.createImage?.(id)} className="nodrag shrink-0 font-medium text-acc-ink hover:underline">
              Try again
            </button>
          )}
        </div>
      )}

      {image && (
        <figure className="space-y-1">
          <div className="flex justify-center rounded-md bg-raise p-1.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={image.url}
              alt={`Image for the ${PLATFORM_LABEL[image.platform] ?? ""} post “${data.title ?? ""}”`}
              width={image.w}
              height={image.h}
              loading="lazy"
              draggable={false}
              className="block h-auto max-h-[260px] w-auto max-w-full rounded-[5px]"
            />
          </div>
          <figcaption className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink3">
            <span>
              {image.ratio} · {image.w}×{image.h} · {fileSizeWords(image.bytes)}
            </span>
            <span aria-hidden>·</span>
            <span className="truncate">{image.modelName}</span>
          </figcaption>
          {image.note && (
            <StatusMark tone="mid" wrap className="text-[11px] leading-4 text-ink2">
              {image.note}
            </StatusMark>
          )}
          <div className="flex flex-wrap items-center gap-[5px]">
            {flow.createImage && (
              <button type="button" className={ICON_BTN} onClick={() => flow.createImage?.(id)} title="Make this image again (asks first, with the price)">
                <RefreshCw aria-hidden /> Redo
              </button>
            )}
            <a className={ICON_BTN} href={image.url} download={imageFileName(data.title ?? "post", image)} title="Download the image">
              <Download aria-hidden /> Save
            </a>
            <button
              type="button"
              className={ICON_BTN}
              title="Copy the post's text and image, ready to paste"
              onClick={() => {
                void copyPost(data.markdown ?? "", image)
                  .then(setCopied)
                  .catch(() => setCopied("failed"));
              }}
            >
              {copied === "both" || copied === "text" ? <Check className="text-acc-ink" aria-hidden /> : <Copy aria-hidden />}
              {copied === "both" ? "Copied" : copied === "text" ? "Copied text" : copied === "failed" ? "Couldn't copy" : "Copy"}
            </button>
            <button
              type="button"
              className={`${ICON_BTN} ml-auto w-[26px] justify-center !border-transparent !px-0 hover:bg-raise hover:!text-bad`}
              title="Take the image off this post (it stays in your Library)"
              aria-label="Remove the image from this post (it stays in your Library)"
              onClick={() => flow.setNodeData(id, { image: undefined, imageJob: undefined })}
            >
              <Trash2 aria-hidden />
            </button>
          </div>
          <span className="sr-only" aria-live="polite">
            {copied === "both" ? "Copied the post and its image" : copied === "text" ? "Copied the post's text; this browser could not copy the image" : ""}
          </span>
        </figure>
      )}
    </div>
  );
}

/** The "Image" button in a post's action row (no image yet, nothing being made). */
export function CreateImageButton({ id, data, className }: { id: string; data: FlowNodeData; className: string }) {
  const flow = useFlow();
  if (!flow.createImage || postImageOf(data.image) || (data.imageJob && (data.imageJob as ImageJobState).status !== "error")) return null;
  return (
    <button type="button" title="Create an image for this post at the platform's size (asks first, with the price)" onClick={() => flow.createImage?.(id)} className={className}>
      <ImagePlus aria-hidden /> Image
    </button>
  );
}

/** "Copy" on a post with no image: the words alone, ready to paste. */
export function CopyPostButton({ data, className }: { data: FlowNodeData; className: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);
  if (postImageOf(data.image)) return null;
  return (
    <button
      type="button"
      title="Copy the post's text, ready to paste"
      className={className}
      onClick={() => {
        void copyPost(data.markdown ?? "", null)
          .then(() => setState("done"))
          .catch(() => setState("failed"));
      }}
    >
      {state === "done" ? <Check className="text-acc-ink" aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{state === "done" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy"}</span>
    </button>
  );
}

/* ───────────────────────────── the card ───────────────────────────── */

type CardModel = ImageModelCaps & { maxN?: number; notes?: string };

interface CardOptions {
  models: CardModel[];
  defaultModel: string | null;
  brands: ImageBrandOption[];
  defaultBrand: string;
  openaiConfigured: boolean;
  openrouterConfigured: boolean;
  stale?: boolean;
}

/** One image the runner makes: everything POST /api/flow/image takes, as it was approved on the card. */
export interface ImageJob {
  /**
   * The site the card was approved for: whose brands it offered, and where the image is saved. Nothing
   * chosen while the image waits in the queue changes it, like the model and quality it was priced with.
   */
  property: string | null;
  nodeId: string;
  title: string;
  platform: Platform;
  formatId: string | null;
  specId: string;
  modelId: string;
  quality: string | null;
  prompt: string;
  brand: string;
  style: string;
  logo: boolean;
  /** The prompt is the user's own writing (kept by a later Redo instead of rebuilt). */
  promptEdited: boolean;
  /** The user's yes to paying again for an image that may have been charged for: its token. */
  tryAgain?: string | null;
}

/** A refused image the user is asked about: paying again (`free` false), or saving the kept one. */
interface RetryAsk {
  job: QueuedImage;
  token: string;
  free: boolean;
  message: string;
}

/** An image in the queue, with the document its post is in. Another one can be open when its turn comes. */
interface QueuedImage extends ImageJob {
  flowId: string | null;
  /** The card the user said yes to priced this model and quality: the server makes only that. */
  approved: { model: string; quality: string | null };
}

interface PostChoice {
  include: boolean;
  specId: string;
  text: TextMode;
  headline: string;
  /** The user's own prompt; absent while it follows the options. */
  edited?: string;
  /** That prompt is the one they wrote for the previous image (said, with Rebuild). */
  editedBefore?: boolean;
}

const FIELD = "rn-in disabled:cursor-not-allowed disabled:opacity-60";
const LABEL = "mb-1.5 block text-[11px] leading-4 text-ink2";

function Swatches({ colors }: { colors: string[] }) {
  if (!colors.length) return null;
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden>
      {colors.slice(0, 5).map((c) => (
        <span key={c} className="h-3 w-3 rounded-full border border-line2" style={{ background: c }} />
      ))}
    </span>
  );
}

/** Read once per card: the models with a key set, and the brands. */
const loadOptions = (property: string | null): Promise<Answer<CardOptions>> =>
  ask<CardOptions>(`/api/flow/image${property ? `?property=${encodeURIComponent(property)}` : ""}`, "Couldn’t load the image models and brands.", { cache: "no-store" });

export function CreateImageCard({
  posts,
  property,
  busyElsewhere,
  onCancel,
  onCreate,
}: {
  posts: ImagePost[];
  property: string | null;
  /** Images are already being made: these join the queue. */
  busyElsewhere: boolean;
  onCancel: () => void;
  onCreate: (jobs: ImageJob[]) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [loaded, setLoaded] = useState<{ property: string | null; options: CardOptions } | null>(null);
  // Another property's models and brands are never shown or sent for this one, not even until they're cleared.
  const options = loaded && loaded.property === property ? loaded.options : null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [modelId, setModelId] = useState("");
  const [quality, setQuality] = useState("");
  const [brandId, setBrandId] = useState("none");
  const [style, setStyle] = useState(DEFAULT_STYLE);
  const [logo, setLogo] = useState(true);
  const single = posts.length === 1;
  const previous = single ? posts[0].current : null;
  const [choices, setChoices] = useState<Record<string, PostChoice>>(() =>
    Object.fromEntries(
      posts.map((p) => {
        const format = imageFormatFor(p.formatId, p.platform)!;
        const prior = p.current;
        const specId = prior && format.options.includes(prior.specId) ? prior.specId : format.spec;
        return [
          p.nodeId,
          {
            // In a batch, a post that already has an image is left alone unless ticked.
            include: single || !prior,
            specId,
            text: format.text,
            headline: postHeadline(p.markdown),
            // Only a prompt the user wrote themselves comes back; one the options built is rebuilt
            // from today's options (brand, style, model, size), as a new card would.
            ...(prior?.prompt && prior.promptEdited ? { edited: prior.prompt, editedBefore: true } : {}),
          },
        ];
      }),
    ),
  );

  useModal(panelRef, onCancel);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setLoaded(null);
    void loadOptions(property).then(({ data: o, problem }) => {
      if (cancelled) return;
      if (problem !== undefined) {
        setLoadError(problem);
        return;
      }
      setLoaded({ property, options: o });
      const model = o.models.find((m) => m.id === previous?.model) ?? o.models.find((m) => m.id === o.defaultModel) ?? defaultImageModel(o) ?? null;
      setModelId(model?.id ?? "");
      const qs = imageQualities(model);
      setQuality(qs.includes("medium") ? "medium" : (qs[0] ?? ""));
      const brand = o.brands.find((b) => b.id === previous?.brand) ?? o.brands.find((b) => b.id === o.defaultBrand);
      setBrandId(brand?.id ?? "none");
      if (previous?.style) setStyle(previous.style);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [property, attempt]);

  const model = options?.models.find((m) => m.id === modelId) ?? null;
  const brand = options?.brands.find((b) => b.id === brandId) ?? null;
  const qualities = imageQualities(model);
  const logoPossible = !!brand?.hasLogo && !!model && model.maxReferences > 0;
  const useLogo = logo && logoPossible;

  const built = useMemo(() => {
    const out: Record<string, { prompt: string; fitNote: string | null }> = {};
    for (const p of posts) {
      const c = choices[p.nodeId];
      const spec = imageSpec(c.specId);
      const format = imageFormatFor(p.formatId, p.platform);
      if (!spec || !format) continue;
      const plan = model ? planImage(spec, model) : null;
      out[p.nodeId] = {
        prompt: plan
          ? buildImagePrompt({ markdown: p.markdown, platformLabel: PLATFORM_LABEL[p.platform], role: format.role, plan, style, text: c.text, headline: c.headline, brand, logo: useLogo })
          : "",
        fitNote:
          plan?.fit === "crop"
            ? `${model?.name} makes ${plan.genRatio}, not ${spec.ratio}: the edges are cropped to fit.`
            : plan?.fit === "pad"
              ? `${model?.name} makes ${plan.genRatio} at the nearest: it is framed to ${spec.ratio} with its own background colour.`
              : null,
      };
    }
    return out;
  }, [posts, choices, model, style, brand, useLogo]);

  const included = posts.filter((p) => choices[p.nodeId]?.include);
  const promptOf = (p: ImagePost) => choices[p.nodeId]?.edited ?? built[p.nodeId]?.prompt ?? "";
  const cost = model ? imageCost(model, Math.max(1, included.length), quality || null) : null;
  const missingPrompt = included.some((p) => !promptOf(p).trim());
  const canCreate = !!model && included.length > 0 && !missingPrompt;
  const totalShort = cost?.total != null ? `${cost.ceiling ? "≤ " : cost.approx ? "≈" : ""}$${cost.total < 0.1 ? cost.total.toFixed(3) : cost.total.toFixed(2)}` : null;

  const patch = (nodeId: string, next: Partial<PostChoice>) => setChoices((prev) => ({ ...prev, [nodeId]: { ...prev[nodeId], ...next } }));

  const create = () => {
    if (!canCreate || !model) return;
    onCreate(
      included.map((p) => ({
        property,
        nodeId: p.nodeId,
        title: p.title,
        platform: p.platform,
        formatId: p.formatId,
        specId: choices[p.nodeId].specId,
        modelId: model.id,
        quality: quality || null,
        prompt: promptOf(p),
        brand: brandId,
        style,
        logo: useLogo,
        promptEdited: choices[p.nodeId].edited !== undefined,
      })),
    );
  };

  const noModel = !!options && !options.models.length;

  return createPortal(
    // Keys stay in the card: the canvas's shortcuts and React Flow's Backspace-deletes-the-selected-node
    // listen on the window and document, and would act on the canvas behind it.
    <div className="nokey rn-scrim z-[98] flex items-center justify-center p-4" role="presentation" onClick={onCancel} onKeyDown={(e) => e.stopPropagation()}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="rn-dialog flex max-h-[min(90vh,860px)] w-full max-w-[680px] flex-col overflow-hidden text-xs focus:outline-none"
      >
        <header className="flex shrink-0 items-start gap-2.5 border-b border-line py-3 pr-3 pl-4">
          <ImagePlus className="mt-0.5 h-4 w-4 shrink-0 text-acc-ink" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-ink">
              {single ? (previous ? "Make this post's image again" : "Create an image for this post") : `Create images for ${posts.length} posts`}
            </h2>
            <p className="mt-0.5 leading-[18px] text-ink2">
              Each image is made at its platform&apos;s size, saved on the post and in your Library. Nothing is made until you press Create.
            </p>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {!options && !loadError && (
            <div className="space-y-2" aria-busy="true" aria-label="Loading the image models and brands">
              <div className="h-8 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />
              <div className="h-8 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />
              <div className="h-24 animate-pulse rounded-md bg-raise motion-reduce:animate-none" />
            </div>
          )}

          {loadError && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5">
              <StatusMark tone="bad" wrap className="flex-1">
                {loadError} Nothing was spent.
              </StatusMark>
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="rn-btn rn-btn-sm">
                Try again
              </button>
            </div>
          )}

          {noModel && (
            <div className="rounded-lg border border-line2 bg-raise p-3 leading-[18px] text-ink2">
              <p className="font-medium text-ink">No image model is set up yet</p>
              <p className="mt-1">
                Add an OpenAI API key (GPT Image 2) or an OpenRouter key in{" "}
                <Link href="/settings/keys" className="font-medium text-acc-ink hover:underline">
                  Settings → Keys
                </Link>
                , then come back to create images.
              </p>
            </div>
          )}

          {options && !noModel && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={LABEL} htmlFor={`${titleId}-brand`}>
                    Brand
                  </label>
                  <select id={`${titleId}-brand`} className={FIELD} value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                    {options.brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                        {b.id === "kit" ? " (report branding)" : ""}
                      </option>
                    ))}
                  </select>
                  {brand && brand.id !== "none" && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink2">
                      <Swatches colors={brand.colors} />
                      {brand.font && <span>{brand.font}</span>}
                      {brand.tone.length > 0 && <span>· {brand.tone.join(", ")}</span>}
                    </p>
                  )}
                </div>

                <div>
                  <label className={LABEL} htmlFor={`${titleId}-model`}>
                    Image model
                  </label>
                  <select
                    id={`${titleId}-model`}
                    className={FIELD}
                    value={modelId}
                    onChange={(e) => {
                      setModelId(e.target.value);
                      const next = options.models.find((m) => m.id === e.target.value) ?? null;
                      const qs = imageQualities(next);
                      setQuality(qs.includes(quality) ? quality : qs.includes("medium") ? "medium" : (qs[0] ?? ""));
                    }}
                  >
                    {options.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} · {m.provider === "openai" ? "your OpenAI key" : "OpenRouter"}
                        {m.pricePerImage != null ? ` · ${m.priceUnit === "token" || m.priceUnit === "megapixel" ? "≈" : ""}$${m.pricePerImage.toFixed(m.pricePerImage < 0.1 ? 3 : 2)}/image` : " · price not listed"}
                      </option>
                    ))}
                  </select>
                  {options.stale && <p className="mt-1 text-[11px] text-ink2">Couldn&apos;t reach OpenRouter just now, so only OpenAI models are listed.</p>}
                </div>

                {qualities.length > 0 && (
                  <div>
                    <label className={LABEL} htmlFor={`${titleId}-quality`}>
                      Quality
                    </label>
                    <select id={`${titleId}-quality`} className={FIELD} value={quality} onChange={(e) => setQuality(e.target.value)}>
                      {qualities.map((q) => (
                        <option key={q} value={q}>
                          {q[0].toUpperCase() + q.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-end">
                  <label className={`flex items-start gap-2 pb-2 ${logoPossible ? "text-ink" : "text-ink2"}`}>
                    <input type="checkbox" className="mt-px h-4 w-4 accent-acc" checked={useLogo} disabled={!logoPossible} onChange={(e) => setLogo(e.target.checked)} />
                    <span>
                      Put the brand&apos;s logo on it
                      <span className="block text-[11px] text-ink2">
                        {!brand || brand.id === "none" ? "Pick a brand to use its logo." : !brand.hasLogo ? "This brand has no logo saved." : !logoPossible ? "This model can't take a logo image." : "Sent to the model as a reference image."}
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <fieldset>
                <legend className={LABEL}>Style</legend>
                <div className="flex flex-wrap gap-1.5">
                  {IMAGE_STYLES.map((s) => (
                    <label
                      key={s.id}
                      className={`rn-chip focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-acc ${
                        style === s.id ? "!border-acc !bg-tint !text-ink" : ""
                      }`}
                    >
                      <input type="radio" name={`${titleId}-style`} value={s.id} checked={style === s.id} onChange={() => setStyle(s.id)} className="sr-only" />
                      {s.label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="space-y-3">
                <div className="text-xs font-medium text-ink">{single ? "The post" : `Posts (${included.length} of ${posts.length} picked)`}</div>
                {posts.map((p) => {
                  const c = choices[p.nodeId];
                  const format = imageFormatFor(p.formatId, p.platform)!;
                  const spec = imageSpec(c.specId)!;
                  const b = built[p.nodeId];
                  const pid = `${titleId}-${p.nodeId}`;
                  return (
                    <section key={p.nodeId} aria-labelledby={`${pid}-title`} className={`rounded-lg border p-3 ${c.include ? "border-line bg-sunk" : "border-dashed border-line2"}`}>
                      <div className="flex items-center gap-2">
                        {!single && (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-acc"
                            checked={c.include}
                            onChange={(e) => patch(p.nodeId, { include: e.target.checked })}
                            aria-label={`Create an image for “${p.title}”`}
                          />
                        )}
                        <PlatformLogo platform={p.platform} size={18} />
                        <h3 id={`${pid}-title`} className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                          {p.title}
                        </h3>
                        {p.current && <span className="shrink-0 text-[11px] text-ink2">{c.include ? "replaces its image" : "has an image"}</span>}
                      </div>
                      {c.include && (
                        <div className="mt-3 space-y-3">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div>
                              <label className={LABEL} htmlFor={`${pid}-size`}>
                                Size
                              </label>
                              <select id={`${pid}-size`} className={FIELD} value={c.specId} onChange={(e) => patch(p.nodeId, { specId: e.target.value })} disabled={format.options.length < 2}>
                                {format.options.map((sid) => {
                                  const s = imageSpec(sid)!;
                                  return (
                                    <option key={sid} value={sid}>
                                      {s.label} · {s.ratio} · {s.w}×{s.h}
                                    </option>
                                  );
                                })}
                              </select>
                            </div>
                            <div>
                              <label className={LABEL} htmlFor={`${pid}-words`}>
                                Words on the image
                              </label>
                              <select id={`${pid}-words`} className={FIELD} value={c.text} onChange={(e) => patch(p.nodeId, { text: e.target.value as TextMode })}>
                                <option value="none">No words (the post says them)</option>
                                <option value="headline">A headline</option>
                              </select>
                            </div>
                          </div>
                          <p className="text-[11px] leading-4 text-ink2">
                            {sizeWords(spec, PLATFORM_LABEL[p.platform])}: {spec.use}. For {format.role}.{b?.fitNote ? ` ${b.fitNote}` : ""}
                          </p>
                          {c.text === "headline" && (
                            <div>
                              <label className={LABEL} htmlFor={`${pid}-headline`}>
                                Headline, exactly as it should read
                              </label>
                              <input id={`${pid}-headline`} className={FIELD} value={c.headline} maxLength={70} onChange={(e) => patch(p.nodeId, { headline: e.target.value })} />
                            </div>
                          )}
                          <div>
                            <div className="mb-1.5 flex items-center gap-2">
                              <label className={`${LABEL} !mb-0 flex-1`} htmlFor={`${pid}-prompt`}>
                                Prompt — sent exactly as written
                              </label>
                              {c.edited !== undefined && (
                                <button type="button" onClick={() => patch(p.nodeId, { edited: undefined, editedBefore: false })} className="text-[11px] font-medium text-acc-ink hover:underline">
                                  Rebuild from the options
                                </button>
                              )}
                            </div>
                            <textarea
                              id={`${pid}-prompt`}
                              className={`${FIELD} min-h-[148px] resize-y font-mono !text-[11px] !leading-[17px]`}
                              value={promptOf(p)}
                              maxLength={4000}
                              onChange={(e) => patch(p.nodeId, { edited: e.target.value, editedBefore: false })}
                              aria-describedby={`${pid}-prompt-hint`}
                            />
                            <p id={`${pid}-prompt-hint`} className="mt-1 text-[11px] leading-4 text-ink3">
                              {c.editedBefore
                                ? "You wrote this prompt for the last image, so it is kept as it is. Rebuild from the options to use the choices above."
                                : c.edited !== undefined
                                  ? "Your edits are kept; changing the options above no longer rewrites it."
                                  : "Built from the options above and the post. Edit it freely."}
                            </p>
                          </div>
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <footer className="shrink-0 border-t border-line px-4 py-3">
          {model && cost && (
            <p className="mb-2.5 leading-[18px] text-ink2">
              <span className="font-semibold text-ink">
                {included.length} image{included.length === 1 ? "" : "s"} with {model.name}
              </span>{" "}
              {model.provider === "openai" ? "on your OpenAI key" : "through OpenRouter"}: {included.length ? cost.words : "pick at least one post"}.
              {busyElsewhere && " They join the images already being made."}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rn-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={create}
              disabled={!canCreate}
              className="rn-btn rn-btn-pri"
            >
              <ImagePlus aria-hidden />
              {included.length > 1 ? `Create ${included.length} images` : "Create image"}
              {totalShort && included.length > 0 ? ` · ${totalShort}` : ""}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/* ───────────────────────────── the runner ───────────────────────────── */

/**
 * The requests in flight, kept in this browser (per flow and post) for as long as each is out: a
 * reload or a closed canvas loses the page that was waiting, and the next canvas to open that flow
 * reads this to know an image may still land on the post (the server puts it there) rather than
 * showing a post stuck on "Creating…" or a blank one.
 */
const IN_FLIGHT_KEY = "rn.flow.images.inFlight.v1";
type InFlightRecords = Record<string, InFlightImage>;
const inFlightKey = (flowId: string, nodeId: string) => `${flowId}:${nodeId}`;

function readInFlight(): InFlightRecords {
  try {
    const raw = JSON.parse(window.localStorage.getItem(IN_FLIGHT_KEY) ?? "{}") as InFlightRecords;
    if (!raw || typeof raw !== "object") return {};
    // Anything older than a request can live is noise from a crash; drop it.
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, r]) => r && typeof r.startedAt === "number" && now - r.startedAt < 2 * IN_FLIGHT_MS));
  } catch {
    return {};
  }
}

function writeInFlight(records: InFlightRecords): void {
  try {
    if (Object.keys(records).length) window.localStorage.setItem(IN_FLIGHT_KEY, JSON.stringify(records));
    else window.localStorage.removeItem(IN_FLIGHT_KEY);
  } catch {
    /* private mode or storage off: a reload then shows the post as stopped, never stuck */
  }
}

function rememberInFlight(flowId: string, nodeId: string, record: InFlightImage): void {
  writeInFlight({ ...readInFlight(), [inFlightKey(flowId, nodeId)]: record });
}

function forgetInFlight(flowId: string, nodeId: string): void {
  const all = readInFlight();
  delete all[inFlightKey(flowId, nodeId)];
  writeInFlight(all);
}

/** Said on a post whose request was out when the canvas went away and never came back to it. */
const NEVER_ARRIVED = "it was being made when the canvas closed and did not come back to this post. If it was made, it is in your Library";
/** Said when the reload cut the request off before the server made anything. */
const CUT_OFF = "the canvas was reloaded or closed before the image was made";

interface RunState {
  total: number;
  done: number;
  made: number;
  failed: number;
  /** Queued images Stop cleared (never started, never paid for). */
  skipped: number;
  current: string | null;
  stopping: boolean;
  finished: boolean;
}

export function usePostImages({
  property,
  flowIdRef,
  nodesRef,
  patchNode,
}: {
  property: string | null;
  flowIdRef: React.RefObject<string | null>;
  nodesRef: React.RefObject<FlowNode[]>;
  patchNode: (id: string, data: Partial<FlowNodeData>) => void;
}) {
  const [card, setCard] = useState<ImagePost[] | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const queue = useRef<QueuedImage[]>([]);
  const running = useRef(false);
  const unmounted = useRef(false);
  /** Posts this canvas is watching for an image a previous canvas asked for. */
  const watching = useRef(new Set<string>());
  /** Refused images waiting for the user's answer, oldest first. */
  const [asks, setAsks] = useState<RetryAsk[]>([]);

  /** Shows an image's progress on its post, only while its document is open: another can have a post with the same id. */
  const patchPost = useCallback(
    (job: QueuedImage, data: Partial<FlowNodeData>) => {
      if (job.flowId === flowIdRef.current) patchNode(job.nodeId, data);
    },
    [patchNode, flowIdRef],
  );

  /** Take every image not started yet off the queue (never made, never paid for); how many went. */
  const clearQueue = useCallback((): number => {
    const left = queue.current.splice(0);
    for (const j of left) patchPost(j, { imageJob: undefined });
    return left.length;
  }, [patchPost]);

  // Leaving the canvas stops the queue: nobody is there to see images being paid for.
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      queue.current.splice(0);
    };
  }, []);

  const openFor = useCallback(
    (ids: string[]) => {
      const posts = ids.map((id) => imagePostOf(nodesRef.current?.find((n) => n.id === id))).filter((p): p is ImagePost => !!p);
      if (posts.length) setCard(posts);
    },
    [nodesRef],
  );

  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    while (queue.current.length && !unmounted.current) {
      const job = queue.current.shift()!;
      patchPost(job, { imageJob: { status: "running", specId: job.specId } });
      setRun((r) => (r ? { ...r, current: job.title } : r));
      let ok = false;
      const { flowId } = job;
      if (flowId) {
        const before = flowId === flowIdRef.current ? postImageOf(nodesRef.current?.find((n) => n.id === job.nodeId)?.data.image) : null;
        rememberInFlight(flowId, job.nodeId, { startedAt: Date.now(), specId: job.specId, previousUrl: before?.url ?? null });
      }
      try {
        const res = await fetch("/api/flow/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(job),
        });
        const json = (await res.json().catch(() => null)) as { image?: PostImage; message?: string; error?: string; token?: string } | null;
        if (res.ok && json?.image) {
          patchPost(job, { image: json.image, imageJob: undefined });
          ok = true;
        } else {
          patchPost(job, { imageJob: { status: "error", specId: job.specId, error: json?.message || "the image model failed" } });
          const token = json?.token;
          const free = json?.error === "cannot_keep" || json?.error === "image_not_downloaded";
          if (token && (free || json?.error === "maybe_charged" || json?.error === "image_lost")) {
            setAsks((a) => [...a.filter((x) => x.token !== token), { job, token, free, message: json?.message || "" }]);
          }
        }
      } catch {
        patchPost(job, { imageJob: { status: "error", specId: job.specId, error: "the app didn't answer — is it still running?" } });
      }
      if (flowId) forgetInFlight(flowId, job.nodeId);
      setRun((r) => (r ? { ...r, done: r.done + 1, made: r.made + (ok ? 1 : 0), failed: r.failed + (ok ? 0 : 1) } : r));
    }
    running.current = false;
    setRun((r) => (r ? { ...r, current: null, stopping: false, finished: true } : r));
  }, [patchPost, flowIdRef, nodesRef]);

  /**
   * Watch a saved post for the image a previous canvas asked for (the server writes it there when
   * it lands), until it arrives, the server says it failed, or a request could no longer be out.
   */
  const watch = useCallback(
    async (flowId: string, nodeId: string, record: InFlightImage) => {
      const key = inFlightKey(flowId, nodeId);
      if (watching.current.has(key)) return;
      watching.current.add(key);
      // Polls in a row that found the server not making it (a reload can cut a request off before it runs).
      let idle = 0;
      try {
        while (!unmounted.current && Date.now() - record.startedAt < IN_FLIGHT_MS) {
          await new Promise((r) => setTimeout(r, 2000));
          if (unmounted.current) return;
          const res = await fetch(`/api/flow/image?flowId=${encodeURIComponent(flowId)}&nodeId=${encodeURIComponent(nodeId)}`, { cache: "no-store" }).catch(() => null);
          if (res?.status === 404) {
            forgetInFlight(flowId, nodeId);
            return;
          }
          const json = (res?.ok ? await res.json().catch(() => null) : null) as { image?: PostImage | null; imageJob?: { status?: string; error?: string } | null; inFlight?: boolean } | null;
          if (json?.image && json.image.url !== record.previousUrl) {
            patchNode(nodeId, { image: json.image, imageJob: undefined });
            forgetInFlight(flowId, nodeId);
            return;
          }
          if (json?.imageJob?.status === "error") {
            patchNode(nodeId, { imageJob: { status: "error", specId: record.specId, error: json.imageJob.error || "the image model failed" } });
            forgetInFlight(flowId, nodeId);
            return;
          }
          // Not being made, and no new image twice running: the request never ran (nothing was spent).
          idle = json && json.inFlight === false ? idle + 1 : 0;
          if (idle >= 2) {
            patchNode(nodeId, { imageJob: { status: "error", specId: record.specId, error: CUT_OFF } });
            forgetInFlight(flowId, nodeId);
            return;
          }
        }
        if (!unmounted.current) {
          patchNode(nodeId, { imageJob: { status: "error", specId: record.specId, error: NEVER_ARRIVED } });
          forgetInFlight(flowId, nodeId);
        }
      } finally {
        watching.current.delete(key);
      }
    },
    [patchNode],
  );

  /**
   * When a canvas opens: settle every post a previous canvas left mid-image (lib/flow/socialImages
   * settleImageJob) — the image picked up, "Creating…" while a request may still land, or "not
   * made" with Try again. Also clears queued/running states an older canvas saved.
   */
  const settle = useCallback(
    (flowId: string, nodes: FlowNode[]) => {
      const records = readInFlight();
      const now = Date.now();
      const present = new Set(nodes.map((n) => n.id));
      for (const key of Object.keys(records)) {
        if (key.startsWith(`${flowId}:`) && !present.has(key.slice(flowId.length + 1))) forgetInFlight(flowId, key.slice(flowId.length + 1));
      }
      for (const n of nodes) {
        if (n.data?.kind !== "social") continue;
        const record = records[inFlightKey(flowId, n.id)] ?? null;
        const what = settleImageJob(n.data, record, now);
        if (what === "resume" && record) {
          patchNode(n.id, { imageJob: { status: "running", specId: record.specId } });
          void watch(flowId, n.id, record);
        } else if (what === "clear") {
          patchNode(n.id, { imageJob: undefined });
          if (record) forgetInFlight(flowId, n.id);
        } else if (what === "stopped") {
          patchNode(n.id, { imageJob: { status: "error", specId: record?.specId, error: record ? NEVER_ARRIVED : STOPPED_WHEN_LEFT } });
          if (record) forgetInFlight(flowId, n.id);
        } else if (record) {
          forgetInFlight(flowId, n.id);
        }
      }
    },
    [patchNode, watch],
  );

  const start = useCallback(
    (jobs: ImageJob[]) => {
      setCard(null);
      if (!jobs.length) return;
      const queued = jobs.map((j) => ({ ...j, flowId: flowIdRef.current, approved: { model: j.modelId, quality: j.quality } }));
      for (const j of queued) patchPost(j, { imageJob: { status: "queued", specId: j.specId } });
      queue.current.push(...queued);
      setRun((r) =>
        r && !r.finished
          ? { ...r, total: r.total + jobs.length, stopping: false }
          : { total: jobs.length, done: 0, made: 0, failed: 0, skipped: 0, current: null, stopping: false, finished: false },
      );
      void drain();
    },
    [drain, patchPost, flowIdRef],
  );

  /** Stop: the image being made finishes (it cannot be cancelled and is already paid for); the rest are not made. */
  const stopRun = useCallback(() => {
    const skipped = clearQueue();
    setRun((r) => (r ? { ...r, skipped: r.skipped + skipped, total: r.total - skipped, stopping: true } : r));
  }, [clearQueue]);

  // A finished summary goes away on its own after a while.
  useEffect(() => {
    if (!run?.finished) return;
    const t = setTimeout(() => setRun((r) => (r?.finished ? null : r)), 12_000);
    return () => clearTimeout(t);
  }, [run?.finished]);

  /** The answer to a refused image: yes makes it again (with the yes to paying again, unless it's free). */
  const answer = useCallback(
    (retry: RetryAsk, yes: boolean) => {
      setAsks((a) => a.filter((x) => x !== retry));
      if (!yes || retry.job.flowId !== flowIdRef.current) return;
      const { flowId: _flowId, approved: _approved, ...job } = retry.job;
      start([{ ...job, tryAgain: retry.free ? null : retry.token }]);
    },
    [start, flowIdRef],
  );

  const retry = asks[0] ?? null;
  const dialog: ReactNode = card ? (
    <CreateImageCard posts={card} property={property} busyElsewhere={!!run && !run.finished} onCancel={() => setCard(null)} onCreate={start} />
  ) : retry ? (
    <ConfirmDialog
      title={retry.free ? `Save the image for “${retry.job.title}” again?` : `Try again anyway for “${retry.job.title}”?`}
      detail={retry.free ? `${retry.message} Nothing new is paid for.` : `${retry.message} Say no to leave it as it is.`}
      confirmLabel={retry.free ? "Try again" : "Try again anyway"}
      tone={retry.free ? "primary" : "danger"}
      onConfirm={() => answer(retry, true)}
      onCancel={() => answer(retry, false)}
    />
  ) : null;

  // At page level, over the Dock (z-95) and under dialogs (z-98), as ConfirmDialog sits: inside the
  // canvas column it fell off a narrow window, and fixed inside the canvas the Dock's buttons
  // covered Stop. Only ever rendered after the user started images, so never on the server.
  const progress: ReactNode = run ? createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[96] flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex max-w-full items-center gap-3 rounded-[10px] border border-line2 bg-panel px-3 py-2.5 text-xs text-ink shadow-[var(--shadow)]"
      >
        {run.finished ? (
          <Check className="h-4 w-4 shrink-0 text-acc-ink" aria-hidden />
        ) : (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-acc-ink motion-reduce:animate-none" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {run.finished
              ? `Made ${run.made} image${run.made === 1 ? "" : "s"}`
              : run.stopping
                ? `Stopping after this image (${Math.min(run.done + 1, run.total)} of ${run.total})…`
                : `Creating images · ${Math.min(run.done + 1, run.total)} of ${run.total}`}
          </p>
          <p className="truncate text-[11px] text-ink2">
            {run.finished
              ? [run.failed ? `${run.failed} failed — the post says why` : "", run.skipped ? `stopped: ${run.skipped} not made, nothing spent on them` : "", !run.failed && !run.skipped ? "Saved on each post and in your Library" : ""]
                  .filter(Boolean)
                  .join(" · ")
              : run.current
                ? `Now: ${run.current}`
                : "Starting…"}
          </p>
          {!run.finished && (
            <div className="mt-1.5 h-1 w-48 max-w-full overflow-hidden rounded-sm bg-line" aria-hidden>
              <div className="h-full bg-acc transition-[width] motion-reduce:transition-none" style={{ width: `${(run.done / Math.max(1, run.total)) * 100}%` }} />
            </div>
          )}
        </div>
        {run.finished ? (
          <button type="button" onClick={() => setRun(null)} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            disabled={run.stopping}
            onClick={stopRun}
            className="rn-btn rn-btn-sm"
          >
            Stop
          </button>
        )}
      </div>
    </div>,
    document.body,
  ) : null;

  return { openFor, settle, dialog, progress };
}
