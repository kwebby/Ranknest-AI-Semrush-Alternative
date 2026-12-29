/**
 * OpenAI gpt-image-2 client. The single place RanknestAI generates images.
 *
 * gpt-image-2 renders text-heavy, photoreal and design imagery, accepts arbitrary
 * WxH sizes and high-fidelity image inputs for editing/style-reference. Responses are
 * always base64 (no url), so we decode and persist to the app DATA DIR and serve it
 * back via GET /api/carousels/img (NOT public/ — Next only serves
 * the files that were there at build time, so slide images written at runtime would
 * show as broken).
 *
 *   POST /v1/images/generations            — text → image
 *   POST /v1/images/edits  (multipart)     — text + reference image(s) → image
 *
 * Image generation is OpenAI-only and independent of the chat provider, so we read
 * OPENAI_API_KEY directly rather than going through the chat provider config.
 *
 * Server-only.
 */

import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { envValue } from "../env-file";
import { resolveImage } from "../carousels/files";
import { chargeOfFetchError, withCharge, type Charged } from "./image-charge";
import type { PaidFor } from "./paid-images";

const OPENAI = "https://api.openai.com/v1";
const MODEL = "gpt-image-2";

export type GenQuality = "low" | "medium" | "high";

/** Is image generation usable (i.e. has the user added an OpenAI key)? */
export async function imageConfigured(): Promise<boolean> {
  return !!(await envValue("OPENAI_API_KEY"));
}

async function apiKey(): Promise<string> {
  const key = await envValue("OPENAI_API_KEY");
  if (!key) throw new Error("openai_key_missing");
  return key;
}

/**
 * Generated slides live in the app data dir, never public/ — see the note above.
 * In dev (no SEOFY_DATA_DIR) we fall back to a local .data folder.
 */
export function carouselImagesDir(): string {
  const base = process.env.SEOFY_DATA_DIR || join(process.cwd(), ".data");
  return join(base, "carousel-images");
}

const IMG_NAME_RE = /^[a-f0-9-]+\.png$/i;

/** Read a persisted carousel PNG by (validated) filename — used by the img route + refBlob. */
export async function readCarouselImage(name: string): Promise<Buffer | null> {
  if (!IMG_NAME_RE.test(name)) return null; // no path traversal
  try {
    return await readFile(join(carouselImagesDir(), name));
  } catch {
    return null;
  }
}

/**
 * Delete one generated slide by (validated) filename. Deleting a carousel leaves its slides on
 * disk; Storage & cleanup calls this once nothing refers to the file any more. False when the
 * name is not one this store writes, or the file was already gone.
 */
export async function deleteCarouselImage(name: string): Promise<boolean> {
  if (!IMG_NAME_RE.test(name)) return false; // no path traversal
  try {
    await unlink(join(carouselImagesDir(), name));
    return true;
  } catch {
    return false;
  }
}

/**
 * Write a carousel PNG into the data dir and return the API URL that serves it. With the same `id`
 * (a UUID), it's the same file and URL every time.
 */
export async function saveCarouselImage(image: Buffer, id: string = randomUUID()): Promise<string> {
  const name = `${id}.png`;
  if (!IMG_NAME_RE.test(name)) throw new Error("not an image id");
  const dir = carouselImagesDir();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), image);
  return `/api/carousels/img?name=${name}`;
}

/** Write a PNG into the data dir and return the API URL that serves it. */
async function persist(image: Buffer, store: "carousel" | "thumb" = "carousel"): Promise<string> {
  if (store === "thumb") {
    const { saveThumbFile } = await import("../thumbs/files");
    const saved = await saveThumbFile(image, {
      fileName: `${randomUUID()}.png`,
      type: "image/png",
      subdir: "generated",
    });
    return saved.url;
  }
  return saveCarouselImage(image);
}

/**
 * Load a reference image as a Blob for multipart upload. Accepts every store: a
 * user upload (/api/carousels/file), a generated slide (/api/carousels/img), a
 * bundled public asset, or a remote URL — see lib/carousels/files.resolveImage.
 */
async function refBlob(ref: string): Promise<Blob | null> {
  const img = await resolveImage(ref);
  return img ? new Blob([new Uint8Array(img.buf)], { type: img.mime }) : null;
}

/**
 * Does this reference actually resolve to bytes?
 *
 * Callers that describe references BY POSITION in the prompt ("the first reference is a
 * style reference") must check this first. A reference that fails to load is silently
 * skipped when the multipart body is built, so everything after it shifts up a slot and
 * the prompt then describes the wrong image.
 */
export async function referenceLoads(ref: string): Promise<boolean> {
  return !!(await resolveImage(ref));
}

export type GenerateImageOpts = {
  prompt: string;
  size: string; // "1024x1280"
  /** How many images to return in ONE call. 1-10; the API bills per image either way. */
  n?: number;
  /**
   * Which store the result lands in. Carousels and Thumb AI keep separate directories and
   * are served by separate routes, so the caller has to say.
   */
  store?: "carousel" | "thumb";
  quality?: GenQuality;
  /** Reference images (any supported ref form) for style consistency / brand logo. */
  references?: string[];
};

/**
 * The statuses OpenAI refuses a request with before doing any work: the key was refused, or a rate
 * limit or the account's quota has been reached. A 400 isn't one, because it can refuse an image that
 * has already been made. Neither is any other status, such as a 5xx.
 */
const REFUSED = new Set([401, 429]);

/**
 * Generate images with gpt-image-2 and persist them. When references are given we
 * use the edits endpoint (multipart) so the model can match an existing slide's
 * style and composite the real brand logo; otherwise the generations endpoint.
 */
export async function generateImages(opts: GenerateImageOpts, paid?: PaidFor): Promise<{ urls: string[] }> {
  const store = opts.store ?? "carousel";
  if (paid) {
    // With `paid` (AI Flow), one image with a record, so a lost or interrupted one isn't paid for twice.
    if ((opts.n ?? 1) !== 1) throw new Error("A paid image's record covers one image.");
    const { payOnce, requestKey } = await import("./paid-images");
    const request = requestKey(["openai", opts.prompt, opts.size, opts.quality ?? null, opts.references ?? [], store]);
    const send = (beforeSend: () => void) => requestImages(opts, beforeSend).then((images) => images.map((bytes) => ({ bytes, link: null, mime: "image/png" })));
    return { urls: [await payOnce(paid, request, send, (bytes) => persist(bytes, store))] };
  }
  const images = await requestImages(opts);
  try {
    return { urls: await Promise.all(images.map((image) => persist(image, store))) };
  } catch (err) {
    throw withCharge(err, "yes");
  }
}

/**
 * generateImages' paid request, without saving the images. Carousels and Thumb AI keep them safe first
 * (./paid-images.ts). `beforeSend` runs just before the request is sent: if it throws, nothing is sent.
 * Each error says whether it was charged for (chargeOf).
 */
export async function requestImages(opts: GenerateImageOpts, beforeSend: () => void = () => undefined): Promise<Buffer[]> {
  /** What an error would mean from here on. */
  let charged: Charged = "no";
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    beforeSend();
    charged = "unknown";
    return fetch(url, { ...init, signal: AbortSignal.timeout(240_000) }).catch((err: unknown) => {
      charged = chargeOfFetchError(err, new URL(url).hostname);
      throw err;
    });
  };
  try {
    return await request(opts, send, () => (charged = "no"));
  } catch (err) {
    throw withCharge(err, charged);
  }
}

async function request(
  opts: GenerateImageOpts,
  send: (url: string, init: RequestInit) => Promise<Response>,
  refused: () => void,
): Promise<Buffer[]> {
  const key = await apiKey();
  const quality = opts.quality ?? "medium";
  const refs = (opts.references ?? []).filter(Boolean);
  const n = Math.min(Math.max(opts.n ?? 1, 1), 10);

  let res: Response;
  if (refs.length) {
    const form = new FormData();
    form.append("model", MODEL);
    form.append("prompt", opts.prompt);
    form.append("size", opts.size);
    form.append("quality", quality);
    form.append("n", String(n));
    // PNG, as the generations call asks: every stored image is named .png, and AI Flow's post
    // images are fitted by a PNG-only path on the builds that cannot load sharp (Intel Mac, Windows).
    form.append("output_format", "png");
    let attached = 0;
    // gpt-image-2 accepts up to 16 reference images. A thumbnail routinely needs the
    // template, the subject photo, a logo and a screenshot, so the old cap of 4 was tight.
    for (const r of refs.slice(0, 16)) {
      const blob = await refBlob(r);
      if (blob) {
        form.append("image[]", blob, `ref-${attached}.png`);
        attached++;
      }
    }
    // every reference failed to load → fall back to a plain generation
    if (!attached) return request({ ...opts, references: [] }, send, refused);
    res = await send(`${OPENAI}/images/edits`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
  } else {
    res = await send(`${OPENAI}/images/generations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, prompt: opts.prompt, size: opts.size, quality, n, output_format: "png" }),
    });
  }

  if (!res.ok) {
    // After a redirect, the first address may already have done the work.
    if (REFUSED.has(res.status) && !res.redirected) refused();
    const body = await res.text().catch(() => "");
    // The WHOLE body, not a 400-char slice. OpenAI puts the actionable part (which
    // parameter was wrong, why a prompt was refused) in a nested message that a short
    // truncation reliably cuts off — and an error the user cannot read is an error they
    // cannot act on.
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string; code?: string; type?: string } };
      if (parsed.error?.message) {
        message = parsed.error.message;
        if (parsed.error.code) message += ` (code: ${parsed.error.code})`;
      }
    } catch {
      /* not JSON — the raw body is the best we have */
    }
    throw new Error(
      `OpenAI ${MODEL} — HTTP ${res.status} at ${refs.length ? "/images/edits" : "/images/generations"}: ${message}`,
    );
  }
  const json = (await res.json()) as { data?: { b64_json?: string }[] };
  const items = (json.data ?? []).map((d) => d.b64_json).filter((b): b is string => !!b);
  if (!items.length) throw new Error("gpt-image-2: no image data");
  return items.map((b) => Buffer.from(b, "base64"));
}

/** Single-image convenience wrapper. */
export async function generateImage(opts: GenerateImageOpts): Promise<{ url: string }> {
  const { urls } = await generateImages({ ...opts, n: 1 });
  return { url: urls[0] };
}
