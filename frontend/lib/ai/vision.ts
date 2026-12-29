/**
 * Multimodal ("look at these images and describe them") completions.
 *
 * Used by the carousel template analyser to turn a folder of reference slides into a
 * palette + gpt-image-2 style prompt. Images are inlined as data: URLs rather than
 * passed by URL because the sources are local files in the app data dir that no remote
 * model could fetch — see lib/carousels/files.resolveImage.
 *
 * Provider order: the user's configured chat model first (it may well be multimodal and
 * costs them nothing extra), then a hard fallback to OpenAI gpt-4o if they have an
 * OpenAI key. The first attempt is wrapped in try/catch because a text-only configured
 * model rejects image parts, and falling back is better than failing the job.
 *
 * On a plan ("Use my ChatGPT plan" / "Use my Claude plan") the images go to the plan as data:
 * URLs and nowhere else: a plan that is signed out, at its limit or refuses the pictures throws
 * its own PlanError rather than quietly moving the job to a paid OpenAI key.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { resolveImage } from "@/lib/carousels/files";
import { activeConfig, planVision, type ChatContentPart } from "./provider";

const VISION_FALLBACK_MODEL = "gpt-4o";

/** Any ref lib/carousels/files understands (upload, generated slide, bundled, remote). */
async function toDataUrl(ref: string): Promise<string | null> {
  const img = await resolveImage(ref);
  return img ? `data:${img.mime};base64,${img.buf.toString("base64")}` : null;
}

async function requestVision(
  baseUrl: string,
  apiKey: string,
  model: string,
  system: string,
  prompt: string,
  imageUrls: string[],
): Promise<string> {
  const content: (
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } }
  )[] = [{ type: "text", text: prompt }];
  for (const url of imageUrls) content.push({ type: "image_url", image_url: { url } });

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content },
      ],
      max_completion_tokens: 1600,
    }),
    // Vision over a handful of full-size slides is slow; 150s, not the fetch default.
    signal: AbortSignal.timeout(150_000),
  });
  if (!res.ok) {
    throw new Error(`vision ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }

  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return json.choices?.[0]?.message?.content ?? "";
}

/**
 * Ask a multimodal model about a set of images. `imageRefs` are resolved through
 * lib/carousels/files, so unreadable refs are simply skipped — only an empty result
 * throws ("no_readable_images").
 */
export async function analyzeImages(
  system: string,
  prompt: string,
  imageRefs: string[],
): Promise<string> {
  const imageUrls = (await Promise.all(imageRefs.map(toDataUrl))).filter(
    (url): url is string => !!url,
  );
  if (!imageUrls.length) throw new Error("no_readable_images");
  return analyzeImageUrls(system, prompt, imageUrls);
}

/**
 * The same, for pictures already in hand as `data:` URLs (a picture attached to an AI chat
 * message whose model cannot see pictures is described here, then sent as text).
 */
export async function analyzeImageUrls(
  system: string,
  prompt: string,
  imageUrls: string[],
): Promise<string> {
  if (!imageUrls.length) throw new Error("no_readable_images");

  // A plan answers from the plan or not at all (null = the active source is an API key).
  const content: ChatContentPart[] = [{ type: "text", text: prompt }];
  for (const url of imageUrls) content.push({ type: "image_url", image_url: { url } });
  const planned = await planVision(
    [
      { role: "system", content: system },
      { role: "user", content },
    ],
    { maxTokens: 1600, timeoutMs: 150_000 },
  );
  if (planned !== null) return planned;

  const cfg = await activeConfig();
  if (cfg) {
    try {
      return await requestVision(cfg.baseUrl, cfg.apiKey, cfg.model, system, prompt, imageUrls);
    } catch {
      // configured model isn't multimodal — fall through to OpenAI
    }
  }

  const openaiKey = await envValue("OPENAI_API_KEY");
  if (openaiKey) {
    return await requestVision(
      "https://api.openai.com/v1",
      openaiKey,
      VISION_FALLBACK_MODEL,
      system,
      prompt,
      imageUrls,
    );
  }
  throw new Error("no_vision_provider");
}
