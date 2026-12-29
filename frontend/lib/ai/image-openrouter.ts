/**
 * Generating images through OpenRouter's unified Image API.
 *
 * A separate endpoint from chat completions:
 *
 *   POST /api/v1/images   { model, prompt, input_references[], aspect_ratio, n }
 *
 * `input_references` is the normalised way to pass reference images across every provider
 * behind OpenRouter — HTTP(S) URLs or base64 data URLs — which is what lets a template
 * design and a person's photo work the same way here as they do on the OpenAI path.
 *
 * Results come back base64 and are persisted into the same thumb store the OpenAI path
 * uses, so nothing downstream needs to know which provider produced an image.
 *
 * Server-only.
 */

import { envValue } from "../env-file";
import { resolveImage } from "../carousels/files";
import { chargeOfFetchError, withCharge, type Charged } from "./image-charge";
import type { PaidFor } from "./paid-images";

const OR_IMAGES = "https://openrouter.ai/api/v1/images";

export interface OpenRouterImageOpts {
  model: string;
  prompt: string;
  references?: string[];
  /** "16:9" etc. Passed straight through — the catalogue says which a model accepts. */
  aspectRatio?: string;
  n?: number;
  /** How many references this model actually accepts, from the catalogue. */
  maxReferences?: number;
  /** Only pass these when the catalogue says the model accepts them. */
  quality?: string;
  resolution?: string;
  /** "png" etc. — only when the catalogue lists it for this model (an unsupported value is a 400). */
  outputFormat?: string;
}

export async function openrouterConfigured(): Promise<boolean> {
  return !!(await envValue("OPENROUTER_API_KEY"));
}

/** Reference images must be inlined: OpenRouter cannot reach our localhost API routes. */
async function toDataUrl(ref: string): Promise<string | null> {
  const img = await resolveImage(ref);
  if (!img) return null;
  return `data:${img.mime};base64,${img.buf.toString("base64")}`;
}

/** One image as it came back: the image itself, or a link to it. */
export interface OpenRouterImage {
  bytes: Buffer | null;
  /** It can hold a private token. Never log it, show it or put it in an error. */
  link: string | null;
  mime: string;
}

/**
 * The statuses OpenRouter refuses a request with before doing any work, as explained below: its key
 * was refused, or its account is out of credit. A 429 isn't one, because it can come from a provider
 * OpenRouter tried, after another one had done some work. Neither is any other status.
 */
const REFUSED = new Set([401, 402]);

export async function generateOpenRouterImages(
  opts: OpenRouterImageOpts,
  paid?: PaidFor,
): Promise<{ urls: string[] }> {
  if (paid) {
    // With `paid` (AI Flow), one image with a record, so a lost or interrupted one isn't paid for twice.
    if ((opts.n ?? 1) !== 1) throw new Error("A paid image's record covers one image.");
    const [{ payOnce, requestKey }, { saveThumbFile }] = await Promise.all([import("./paid-images"), import("../thumbs/files")]);
    const request = requestKey(["openrouter", opts.model, opts.prompt, opts.references ?? [], opts.aspectRatio ?? null, opts.maxReferences ?? null, opts.quality ?? null, opts.resolution ?? null, opts.outputFormat ?? null]);
    const save = async (bytes: Buffer, ext: string) => (await saveThumbFile(bytes, { fileName: `or.${ext}`, type: `image/${ext === "jpg" ? "jpeg" : ext === "svg" ? "svg+xml" : ext}`, subdir: "generated" })).url;
    return { urls: [await payOnce(paid, request, (beforeSend) => requestOpenRouterImages(opts, beforeSend), save)] };
  }
  const items = await requestOpenRouterImages(opts);
  try {
    const { saveThumbFile } = await import("../thumbs/files");
    const urls: string[] = [];
    for (const item of items) {
      let buf = item.bytes;
      let mime = item.mime;
      if (!buf && item.link) {
        // Some providers hand back a URL rather than bytes.
        const got = await downloadImage(item.link, mime);
        if (got.bytes) {
          buf = got.bytes;
          mime = got.mime;
        }
      }
      if (!buf) continue;
      const ext = mime.split("/")[1]?.split("+")[0] || "png";
      const saved = await saveThumbFile(buf, {
        fileName: `or.${ext}`,
        type: mime,
        subdir: "generated",
      });
      urls.push(saved.url);
    }

    if (!urls.length) throw new Error("openrouter: no usable image returned");
    return { urls };
  } catch (err) {
    throw withCharge(err, "yes");
  }
}

/**
 * Downloads an image that came back as a link. It's free. `status` is what the link answered, or null
 * when it didn't. It doesn't throw or log, because an error could hold the link.
 */
export async function downloadImage(
  link: string,
  mime: string,
): Promise<{ bytes: Buffer; mime: string } | { bytes: null; status: number | null }> {
  try {
    const r = await fetch(link, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) return { bytes: null, status: r.status };
    return { bytes: Buffer.from(await r.arrayBuffer()), mime: r.headers.get("content-type") ?? mime };
  } catch {
    return { bytes: null, status: null };
  }
}

/**
 * generateOpenRouterImages' paid request, without downloading or saving the images. `beforeSend` runs
 * just before the request is sent: if it throws, nothing is sent. Each error says whether it was
 * charged for (chargeOf).
 */
export async function requestOpenRouterImages(
  opts: OpenRouterImageOpts,
  beforeSend: () => void = () => undefined,
): Promise<OpenRouterImage[]> {
  /** What an error would mean from here on. */
  let charged: Charged = "no";
  const send = async (init: RequestInit): Promise<Response> => {
    beforeSend();
    charged = "unknown";
    return fetch(OR_IMAGES, { ...init, signal: AbortSignal.timeout(300_000) }).catch((err: unknown) => {
      charged = chargeOfFetchError(err, new URL(OR_IMAGES).hostname);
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
  opts: OpenRouterImageOpts,
  send: (init: RequestInit) => Promise<Response>,
  refused: () => void,
): Promise<OpenRouterImage[]> {
  const key = await envValue("OPENROUTER_API_KEY");
  if (!key) {
    throw new Error(
      "No OpenRouter API key set. Add OPENROUTER_API_KEY in Settings, or pick an OpenAI model instead.",
    );
  }

  const cap = Math.max(0, opts.maxReferences ?? 4);
  const refs: string[] = [];
  for (const ref of (opts.references ?? []).slice(0, cap)) {
    const data = await toDataUrl(ref);
    if (data) refs.push(data);
  }

  const body: Record<string, unknown> = {
    model: opts.model,
    prompt: opts.prompt,
    n: Math.min(Math.max(opts.n ?? 1, 1), 10),
  };
  if (opts.aspectRatio) body.aspect_ratio = opts.aspectRatio;
  if (opts.quality) body.quality = opts.quality;
  if (opts.resolution) body.resolution = opts.resolution;
  if (opts.outputFormat) body.output_format = opts.outputFormat;
  if (refs.length) {
    body.input_references = refs.map((url) => ({ type: "image_url", image_url: { url } }));
  }

  const res = await send({
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      // The app's name, for OpenRouter's own usage list.
      "X-Title": "RanknestAI",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    // After a redirect, the first address may already have done the work.
    if (REFUSED.has(res.status) && !res.redirected) refused();
    const body = await res.text().catch(() => "");
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string; code?: number } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      /* not JSON */
    }
    // 401 here almost always means the key itself, not the request — say so, because
    // "User not found" is not a sentence anyone can act on.
    const hint =
      res.status === 401
        ? " — your OpenRouter API key is invalid or expired. Replace it in Settings."
        : res.status === 402
          ? " — your OpenRouter account is out of credit."
          : res.status === 429
            ? " — rate limited by OpenRouter; try again shortly."
            : "";
    throw new Error(`OpenRouter ${opts.model} — HTTP ${res.status}: ${message}${hint}`);
  }

  const json = (await res.json()) as {
    data?: { b64_json?: string; url?: string; media_type?: string }[];
    error?: { message?: string };
  };
  if (json.error?.message) throw new Error(`openrouter: ${json.error.message.slice(0, 200)}`);

  const items = json.data ?? [];
  if (!items.length) throw new Error("openrouter: no image data");

  return items.map((item) => ({
    bytes: item.b64_json ? Buffer.from(item.b64_json, "base64") : null,
    link: item.b64_json ? null : (item.url ?? null),
    mime: item.media_type ?? "image/png",
  }));
}
