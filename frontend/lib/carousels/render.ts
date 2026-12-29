/**
 * Paint ONE carousel slide and write it back into the document.
 *
 * Moved out of POST /api/carousels/image so AI chat can finish a carousel it made (create_carousel)
 * through the very same code the Carousels page uses: the same prompt, the same references, the
 * same model choice, the same write-back. The route is now a thin wrapper around this.
 *
 * Slides are painted one call at a time (never as a batch) so the page can show them arriving
 * and re-roll a single slide; chat paints them in order for the same reason — each slide uses the
 * previous one as its style reference.
 *
 * Nobody pays twice for the same slide. Every caller goes through renderCarouselSlide, which:
 *  - finds the slide by its id and never by its place, because slides can move, come and go during
 *    the minutes an image takes;
 *  - makes one paid image at a time for each slide (`paints` below);
 *  - with `onlyIfMissing`, looks at the saved slide again while it holds that lock, and answers with
 *    the image it already has (`hasItsImage`);
 *  - keeps each image on disk as soon as it arrives, until it's saved (lib/ai/paid-images). Saving it
 *    again is free, even after a restart;
 *  - asks first when an earlier request for the slide may have been charged for. It never tries again by
 *    itself;
 *  - saves the image onto the newest copy of the carousel, changing nothing else in it, with the exact
 *    text it was made from (./made-from).
 *
 * Server-only.
 */

import { imageConfigured, requestImages, saveCarouselImage } from "@/lib/ai/image";
import {
  PaidRefused,
  deleteKept,
  keptFor,
  openKept,
  payForImage,
  requestKey,
  waitingImages,
  type Arrived,
  type PaidImage,
  type PaidOwner,
  type PaidRefusalCode,
  type WaitingImage,
} from "@/lib/ai/paid-images";
import { recordCarousel } from "@/lib/brain/activity";
import { sameMadeFrom } from "./made-from";
import { applyAttachedImageToken, buildSlideImagePrompt } from "./script";
import { SAVE_TRIES, StaleCarouselError, carouselIsGone, getCarousel, updateCarousel } from "./store";
import { DEFAULT_STYLE_PROMPT } from "./style";
import { builtInTemplate } from "./templates";
import { RATIO_DIMS, type CarouselDoc, type CarouselSlide, type MadeFrom } from "./types";

export interface RenderSlideOptions {
  /** A hand-edited prompt that replaces the generated one. */
  prompt?: string;
  /** False stops the previous slide being used as a style reference. */
  referencePrevious?: boolean;
  /** The slide, by its id. It's painted wherever it is now, whatever place was asked for. */
  slideId?: string;
  /**
   * For filling in what's missing: if the saved slide already has an image, that's the answer and
   * nothing is paid. Leave it out to paint a slide again on purpose.
   */
  onlyIfMissing?: boolean;
  /**
   * With `onlyIfMissing`: the image that shows the slide's old text. It counts as missing, unless it was
   * made from exactly the text and settings the slide has now. Any other image was made since, so it's
   * kept.
   */
  replaceImage?: string | null;
  /**
   * The person's yes to paying again, after hearing that an earlier request may have been charged for or
   * that its image was lost. It's the token that came with that message.
   */
  tryAgain?: string | null;
  /**
   * Checked before the image call starts: a Stop pressed while earlier slides were painting must
   * not start (and pay for) another one. It's checked up to the moment the call is sent. A call
   * that has been sent runs to its end, because it has to be paid for anyway.
   */
  signal?: AbortSignal;
}

export interface RenderedSlide {
  url: string;
  slide: CarouselSlide;
  doc: CarouselDoc | null;
  /** This request paid for nothing: the image had already been made. */
  already?: true;
  /** With `already`: it was paid for before, but only saved now. */
  kept?: true;
}

export const ALREADY_GENERATING =
  "This slide's image is already being made, so a second one wasn't started or charged. It will be saved to the carousel when it's done.";

/** Why a slide was not painted, or its image not added. `status` is what the route answers with. */
export class RenderSlideError extends Error {
  constructor(
    readonly code:
      | "openai_key_missing"
      | "not_found"
      | "bad_slide"
      | "canceled"
      | "image_failed"
      | "already_generating"
      | "slide_changed"
      | "not_added"
      | "save_failed"
      | "newer_image"
      | PaidRefusalCode,
    message: string,
    readonly status: number,
    /** An image this request paid for but couldn't add to its slide: its address, or its token before it has one. It's kept. */
    readonly made?: string,
    readonly more: {
      /** What `tryAgain` has to be, to say yes to paying again. */
      token?: string;
      /** The image that saving the kept one would replace. */
      current?: string;
    } = {},
  ) {
    super(message);
    this.name = "RenderSlideError";
  }
}

/* ───────────────────────────── one paid image at a time ───────────────────────────── */

/** What goes on the slide with its image. It's kept with a paid image, so it can be saved later. */
interface SlideSave {
  prompt: string;
  madeFrom: MadeFrom;
  /** The slide's image when this one was asked for, which this one replaces. */
  had: string | null;
  /** Where its file goes: lib/ai/image's own folder, or Thumb AI's for an image from OpenRouter. */
  store: "carousel" | "thumb";
}

/**
 * Kept on `globalThis`, as lib/db/pg keeps its database: Next.js can give each route its own copy of
 * this module, and all of them have to share one lock. The app is one process, so this covers every
 * caller. It's empty again after a restart, which also ends every paid call.
 *
 * A lock has no time limit. One could let a second request in while the first is still being paid for.
 * It can't get stuck either: each step under it ends by itself (the image providers, the model list
 * and the reference pictures all have time limits), and `finally` always lets it go.
 */
interface Paints {
  /** The slides being painted now, as `<carousel id>/<slide id>`. */
  busy: Set<string>;
  /** One set for each request still looking up its slide: what has been painted since it arrived. */
  arriving: Set<Set<string>>;
  /** Called each time a slide's lock goes. */
  waiting: Set<() => void>;
  /** Kept images that are being saved now. */
  saving: Map<string, Promise<RenderedSlide>>;
}

const g = globalThis as typeof globalThis & { __ranknestCarouselPaints?: Partial<Paints> };
const shared = (g.__ranknestCarouselPaints ??= {});
// Each part on its own, so reloading this file during development keeps the locks it already has.
const paints = Object.assign(shared, {
  busy: shared.busy ?? new Set(),
  arriving: shared.arriving ?? new Set(),
  waiting: shared.waiting ?? new Set(),
  saving: shared.saving ?? new Map(),
}) as Paints;

function unlock(key: string): void {
  paints.busy.delete(key);
  for (const look of [...paints.waiting]) look();
}

/** The slides of a carousel that are being painted now, by anyone. `id` is its full id. */
export const slidesBeingPainted = (id: string): string[] =>
  [...paints.busy].filter((key) => key.startsWith(`${id}/`)).map((key) => key.slice(id.length + 1));

/** How long to wait for a slide that's being painted somewhere else: longer than any image takes. Tests shorten it. */
export const SLIDE_WAIT = { ms: 8 * 60_000 };

/**
 * Waits for a slide that's being painted somewhere else. True once it isn't any more, which doesn't mean
 * that it has an image. False when it took too long, or Stop was pressed. It pays for nothing. `id` is the
 * carousel's full id.
 */
export function waitForSlide(id: string, slideId: string, signal?: AbortSignal): Promise<boolean> {
  const key = `${id}/${slideId}`;
  return new Promise((done) => {
    const end = (free: boolean) => {
      clearTimeout(timer);
      paints.waiting.delete(look);
      signal?.removeEventListener("abort", stop);
      done(free);
    };
    const stop = () => end(false);
    const look = () => {
      if (!paints.busy.has(key)) end(true);
    };
    const timer = setTimeout(stop, SLIDE_WAIT.ms);
    paints.waiting.add(look);
    signal?.addEventListener("abort", stop);
    if (signal?.aborted) stop();
    else look();
  });
}

/** The prompt and references one slide is painted from (pure given the document). */
export function slideRequest(doc: CarouselDoc, slideIndex: number, opts: Pick<RenderSlideOptions, "prompt" | "referencePrevious"> = {}): { prompt: string; references: string[] } {
  const slide = doc.slides[slideIndex];
  const preset = builtInTemplate(doc.presetId);
  const coverStyle = doc.source?.styleOverride?.trim() || preset?.imagePrompt || DEFAULT_STYLE_PROMPT;
  // inner slides get their own layout directive; the cover style is the fallback
  const style =
    (slide.role === "body" && (doc.source?.bodyStyleOverride?.trim() || preset?.bodyPrompt?.trim())) || coverStyle;

  const custom = opts.prompt?.trim();
  const prompt = custom
    ? applyAttachedImageToken(custom, !!slide.refImage)
    : buildSlideImagePrompt({
        style,
        role: slide.role,
        headline: slide.headline,
        body: slide.body,
        visual: slide.visual,
        brand: doc.brand,
        credit: doc.credit,
        ratio: doc.ratio,
        index: slideIndex,
        total: doc.slides.length,
        attachImage: !!slide.refImage,
      });

  const references: string[] = [];
  if (slide.refImage) {
    // the user's own photo takes the reference slot outright
    references.push(slide.refImage);
  } else if (opts.referencePrevious !== false && slideIndex > 0) {
    // otherwise feed the previous slide in so the deck stays visually consistent
    const previous = doc.slides[slideIndex - 1];
    if (previous?.imageUrl) references.push(previous.imageUrl);
  }
  if (doc.brand.logoUrl) references.push(doc.brand.logoUrl);
  return { prompt, references };
}

/** Everything that decides a slide's image, apart from the slide before it: that can be repainted without making this a different request. */
const requestOf = (doc: CarouselDoc, at: number, prompt: string): string =>
  requestKey([prompt, doc.slides[at].refImage ?? null, doc.brand.logoUrl ?? null, doc.ratio, doc.quality, doc.provider ?? null, doc.modelId ?? null]);

/** What an image made for this slide now would be made from. With a prompt somebody wrote, it's still the text the slide has now. */
export function madeFromNow(doc: CarouselDoc, at: number): MadeFrom {
  const { headline, body, visual } = doc.slides[at];
  return { headline, body, visual, request: requestOf(doc, at, slideRequest(doc, at).prompt) };
}

/**
 * Whether a slide already has its image, so filling in what's missing pays nothing for it. The image
 * `replace` names doesn't count, because it shows old text, unless it was made from exactly the text and
 * settings the slide has now (it was changed, then changed back).
 */
export function hasItsImage(doc: CarouselDoc, at: number, replace?: string | null): boolean {
  const { imageUrl, madeFrom } = doc.slides[at];
  return !!imageUrl && (imageUrl !== replace || sameMadeFrom(madeFrom, madeFromNow(doc, at)));
}

/** The paid call. `beforeSend` runs just before it's sent: if it throws, nothing is. */
async function makeImage(doc: CarouselDoc, prompt: string, references: string[], beforeSend: () => void): Promise<Arrived[]> {
  // The deck can be painted by any reference-capable model the user picked in setup;
  // absent a choice this is the original OpenAI path, unchanged.
  if (doc.provider === "openrouter" && doc.modelId) {
    const { requestOpenRouterImages } = await import("@/lib/ai/image-openrouter");
    const { listImageModels } = await import("@/lib/ai/image-models");
    const { models } = await listImageModels({ referenceOnly: false });
    const chosen = models.find((m) => m.id === doc.modelId);
    return requestOpenRouterImages(
      {
        model: doc.modelId,
        prompt,
        references,
        aspectRatio: doc.ratio,
        n: 1,
        maxReferences: chosen?.maxReferences ?? 4,
      },
      beforeSend,
    );
  }
  const images = await requestImages({ prompt, size: RATIO_DIMS[doc.ratio].gen, quality: doc.quality, references, n: 1 }, beforeSend);
  return images.map((bytes) => ({ bytes, link: null, mime: "image/png" }));
}

/** Puts a paid image's file where slides' images are kept, and answers with its address: the same one every time. */
async function fileOf(image: PaidImage<SlideSave>): Promise<string> {
  const { bytes, ext } = await image.image();
  if (image.record.save.store === "carousel") return saveCarouselImage(bytes, image.token);
  const { saveThumbFile } = await import("@/lib/thumbs/files");
  return (await saveThumbFile(bytes, { fileName: `or.${ext}`, subdir: "generated", id: image.token })).url;
}

/**
 * Puts a finished image on its slide, in the newest copy of the carousel. It can have changed in the
 * minutes since, so each save goes onto the exact version that was read. If another save gets in
 * first, that one is read and only this slide's image is put on it. `mayReplace` is asked each time about
 * the image the slide has then. Answers `newer` when it says no, "removed" when the slide has gone, and
 * null when the whole carousel has.
 */
async function saveImage(
  id: string,
  slideId: string,
  image: { url: string } & SlideSave,
  mayReplace: (current: string) => boolean = () => true,
): Promise<{ doc: CarouselDoc } | { newer: string } | "removed" | null> {
  let doc = await getCarousel(id);
  for (let tries = 0; doc && tries < SAVE_TRIES; tries++) {
    const slide = doc.slides.find((s) => s.id === slideId);
    if (!slide) return "removed";
    if (slide.imageUrl && !mayReplace(slide.imageUrl)) return { newer: slide.imageUrl };
    const slides: CarouselSlide[] = doc.slides.map((s) =>
      s.id === slideId ? { ...s, imageUrl: image.url, madeFrom: image.madeFrom, imagePrompt: image.prompt, status: "ready" as const, error: null } : s,
    );
    try {
      const saved: CarouselDoc | null = await updateCarousel(id, { slides }, { ifUpdatedAt: doc.updatedAt });
      if (saved) return { doc: saved };
      doc = null;
    } catch (err) {
      if (!(err instanceof StaleCarouselError)) throw err;
      doc = err.current;
    }
  }
  // Only the database can say that it's gone. If it can't be asked, this throws, and the image stays kept.
  if (!doc && (await carouselIsGone(id))) return null;
  throw new Error(doc ? "the carousel kept changing" : "the carousel couldn't be read");
}

const PAID_STATUS: Partial<Record<PaidRefusalCode, number>> = { not_kept: 404, cannot_check: 500, cannot_keep: 500, image_not_downloaded: 502 };

/** A 409 means nothing new was started. With `made`, something was. Any other error stays as it is. */
const asRenderError = (err: unknown, made?: string): unknown =>
  err instanceof PaidRefused
    ? new RenderSlideError(err.code, err.message, made || err.started ? 502 : (PAID_STATUS[err.code] ?? 409), made, err.token ? { token: err.token } : {})
    : err;

/**
 * Saves a paid image on its slide, and keeps it until that's certain. With `paidNow`, this request paid
 * for it, so its error says that (`made`).
 */
async function addToSlide(
  id: string,
  slideId: string,
  image: PaidImage<SlideSave>,
  paidNow: boolean,
  mayReplace?: (current: string, url: string) => boolean,
): Promise<{ url: string; doc: CarouselDoc }> {
  let url = "";
  let saved: Awaited<ReturnType<typeof saveImage>>;
  try {
    url = await fileOf(image);
    saved = await saveImage(id, slideId, { url, ...image.record.save }, mayReplace && ((current) => mayReplace(current, url)));
  } catch (err) {
    const { onDisk } = image;
    image.release();
    const made = paidNow ? url || image.token : undefined;
    if (err instanceof PaidRefused) throw asRenderError(err, made);
    console.error(`[carousels] couldn't save the image made for slide ${slideId} of ${id} (kept as ${image.token}):`, String((err as Error)?.message ?? err).slice(0, 200));
    throw new RenderSlideError(
      "save_failed",
      onDisk
        ? "The image was made but couldn't be saved, so it isn't on its slide. It's been kept: try again, and you won't pay for it again."
        : "The image was made but couldn't be saved, so it isn't on its slide. It's only in memory, because it couldn't be written to disk, so it'll be lost when RanknestAI closes. Try again before then, and you won't pay for it again.",
      500,
      made,
    );
  }
  if (saved !== null && typeof saved === "object" && "newer" in saved) {
    image.release();
    throw new RenderSlideError("newer_image", "This slide has a newer image, so this one wasn't saved. It's still kept, and nothing was paid for.", 409, undefined, { current: saved.newer });
  }
  image.close();
  if (saved === null || saved === "removed") {
    console.warn(`[carousels] the image made for slide ${slideId} of ${id} wasn't added, because its ${saved ? "slide" : "carousel"} is gone (kept as ${url})`);
    throw new RenderSlideError(
      "not_added",
      `The image was made, but its ${saved ? "slide was removed" : "carousel was deleted"} in the meantime, so it wasn't added. The image file has been kept.`,
      409,
      paidNow ? url : undefined,
    );
  }
  recordCarousel(saved.doc);
  return { url, doc: saved.doc };
}

/**
 * Paint one slide of carousel `idOrSeq` and save it: the slide `opts.slideId` names, or the one at
 * `slideIndex` when the request arrives. Throws RenderSlideError.
 */
export async function renderCarouselSlide(idOrSeq: string, slideIndex: number, opts: RenderSlideOptions = {}): Promise<RenderedSlide> {
  const paintedSince = new Set<string>();
  paints.arriving.add(paintedSince);
  let id: string;
  let slideId: string;
  let key: string;
  try {
    if (!(await imageConfigured())) throw new RenderSlideError("openai_key_missing", "openai_key_missing", 400);
    const doc = await getCarousel(String(idOrSeq ?? ""));
    if (!doc) throw new RenderSlideError("not_found", "not_found", 404);
    const slide = opts.slideId ? doc.slides.find((s) => s.id === opts.slideId) : Number.isInteger(slideIndex) ? doc.slides[slideIndex] : undefined;
    if (!slide) {
      if (opts.slideId) throw slideChanged();
      throw new RenderSlideError("bad_slide", "bad_slide", 400);
    }
    if (opts.signal?.aborted) throw new RenderSlideError("canceled", "canceled", 499);

    // The carousel's own id, because a request can also use its short number: both are one lock.
    id = doc.id;
    slideId = slide.id;
    key = `${id}/${slideId}`;
    // There's no `await` between this check and taking the lock, so no other request can get in between.
    // `paintedSince` refuses one that arrived while the slide was being painted but looked it up too
    // slowly to find it locked. With `onlyIfMissing`, the saved slide is checked below instead.
    if (paints.busy.has(key) || (paintedSince.has(key) && !opts.onlyIfMissing)) {
      throw new RenderSlideError("already_generating", ALREADY_GENERATING, 409);
    }
    paints.busy.add(key);
  } finally {
    paints.arriving.delete(paintedSince);
  }

  const paid = { yes: false };
  try {
    return await paintSlide(id, slideId, opts, paid);
  } finally {
    // Together, with no `await` in between, so no request can see the lock gone but not the image.
    if (paid.yes) for (const since of paints.arriving) since.add(key);
    unlock(key);
  }
}

const slideChanged = () =>
  new RenderSlideError("slide_changed", "This slide isn't in the carousel any more, so nothing was made or paid for.", 409);

const slideOf = (id: string, slideId: string): PaidOwner => ({ tool: "carousel", id, slide: slideId });

/** The rest of renderCarouselSlide, while it holds the slide's lock. Sets `paid.yes` once an image has been paid for. */
async function paintSlide(id: string, slideId: string, opts: RenderSlideOptions, paid: { yes: boolean }): Promise<RenderedSlide> {
  // Read again: the copy from before the lock can be older than an image that has just been saved.
  const doc = await getCarousel(id);
  if (!doc) throw new RenderSlideError("not_found", "not_found", 404);
  const at = doc.slides.findIndex((s) => s.id === slideId);
  const slide = doc.slides[at];
  if (!slide) throw slideChanged();
  if (opts.onlyIfMissing && slide.imageUrl && hasItsImage(doc, at, opts.replaceImage)) {
    return { url: slide.imageUrl, slide, doc, already: true };
  }
  const stopIfCancelled = () => {
    if (opts.signal?.aborted) throw new RenderSlideError("canceled", "canceled", 499);
  };
  stopIfCancelled();

  const { prompt, references } = slideRequest(doc, at, opts);
  const owner = slideOf(id, slideId);
  const request = requestOf(doc, at, prompt);
  let image: PaidImage<SlideSave> | null;
  try {
    image = keptFor<SlideSave>(owner, request);
  } catch (err) {
    throw asRenderError(err);
  }
  const already = !!image;
  if (!image) {
    const save: SlideSave = {
      prompt,
      madeFrom: madeFromNow(doc, at),
      had: slide.imageUrl,
      store: doc.provider === "openrouter" && doc.modelId ? "thumb" : "carousel",
    };
    try {
      image = await payForImage(
        { owner, site: doc.property, label: `carousel #${doc.seq}`, request, save, tryAgain: opts.tryAgain },
        (beforeSend) => makeImage(doc, prompt, references, beforeSend),
        stopIfCancelled,
      );
    } catch (err) {
      if (err instanceof RenderSlideError || err instanceof PaidRefused) throw asRenderError(err);
      // Either nothing was sent, or the provider refused it before doing any work.
      throw new RenderSlideError("image_failed", (err as Error).message || "image_failed", 502);
    }
    paid.yes = true;
  }

  const added = await addToSlide(id, slideId, image, !already);
  return {
    url: added.url,
    slide: added.doc.slides.find((s) => s.id === slideId) ?? { ...slide, imageUrl: added.url, status: "ready" },
    doc: added.doc,
    ...(already ? { already: true as const, kept: true as const } : {}),
  };
}

/* ───────────────────────────── kept images ───────────────────────────── */

/** What's waiting for someone on this carousel's slides. `id` is its full id. Throws RenderSlideError if that can't be read. */
export function waitingSlides(id: string): WaitingImage[] {
  try {
    return waitingImages({ tool: "carousel", id });
  } catch (err) {
    throw asRenderError(err);
  }
}

/** A slide's kept images belong to it, and to the site its carousel is for. */
async function keptOwner(id: string, slideId: string): Promise<{ owner: PaidOwner; site: string | null }> {
  const doc = await getCarousel(id);
  if (!doc || doc.id !== id) throw new RenderSlideError("not_found", "This carousel can't be found, so nothing was changed. It may have been deleted.", 404);
  if (!doc.slides.some((s) => s.id === slideId)) throw new RenderSlideError("slide_changed", "This slide isn't in the carousel any more, so nothing was changed.", 409);
  return { owner: slideOf(id, slideId), site: doc.property };
}

/**
 * Saves a kept image on its slide. It never pays for anything. If the slide has been given another image
 * since this one was asked for, that one is only replaced when `replace` names it, so the person knows
 * which image goes. Two of these for the same image at once are one save, and both get its answer.
 */
export function saveKeptImage(id: string, slideId: string, token: string, replace: string | null = null): Promise<RenderedSlide> {
  const same = JSON.stringify([id, slideId, token, replace]);
  const now = paints.saving.get(same);
  if (now) return now;
  const key = `${id}/${slideId}`;
  if (paints.busy.has(key)) {
    return Promise.reject(new RenderSlideError("busy", "This slide's image is being made or saved. Try again when that's done. Nothing was paid for.", 409));
  }
  paints.busy.add(key);
  const save = (async (): Promise<RenderedSlide> => {
    try {
      const { owner, site } = await keptOwner(id, slideId);
      const image = openKept<SlideSave>(owner, site, token);
      const { url, doc } = await addToSlide(id, slideId, image, false, (current, mine) => [mine, image.record.save.had, replace].includes(current));
      const slide = doc.slides.find((s) => s.id === slideId);
      if (!slide) throw slideChanged();
      return { url, slide, doc, already: true };
    } catch (err) {
      throw asRenderError(err);
    } finally {
      paints.saving.delete(same);
      unlock(key);
    }
  })();
  paints.saving.set(same, save);
  return save;
}

/** Deletes a slide's kept image, or clears its warning. Only after someone was told what that means, and said yes. */
export async function deleteKeptImage(id: string, slideId: string, token: string): Promise<void> {
  const { owner, site } = await keptOwner(id, slideId);
  try {
    deleteKept(owner, site, token);
  } catch (err) {
    throw asRenderError(err);
  }
}
