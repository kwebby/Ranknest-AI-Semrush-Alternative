/**
 * Running a Thumb AI generation.
 *
 * Variants are generated as SEPARATE calls with different compositional hints rather than
 * one call with n=3. Asking gpt-image-2 for three images of one prompt returns three near
 * duplicates, which is useless when the whole point is to choose between them.
 *
 * References are ordered deliberately, because the prompt refers to them by position:
 * template first (style only), then the subject photo, then any screenshots.
 *
 * Server-only.
 */

import { generateImages, referenceLoads, requestImages } from "@/lib/ai/image";
import { generateOpenRouterImages, requestOpenRouterImages } from "@/lib/ai/image-openrouter";
import { listImageModels } from "@/lib/ai/image-models";
import { PaidRefused, payForImage, requestKey, type PaidImage } from "@/lib/ai/paid-images";
import { buildThumbPrompt, VARIANT_HINTS } from "./prompt";
import { MAX_VARIATIONS, sizeForRatio, type ThumbSpec, type VariantMeta } from "./types";

export interface RenderResult {
  idx: number;
  /** Empty when the image is `kept`, until it's saved (./paint.ts). */
  imageUrl: string;
  prompt: string;
  meta: VariantMeta;
  kept?: PaidImage<ThumbSave>;
}

/** What's saved with a paid image. It's kept with the image, so it can be saved later. */
export interface ThumbSave {
  idx: number;
  prompt: string;
  meta: VariantMeta;
  /** The variation whose place it takes, and the image that had then. Null adds a new one. */
  replaces: { variantId: string; had: string } | null;
}

/** The project each paid image belongs to. It's kept there as soon as it arrives, until it's saved. */
export interface KeepFor {
  projectId: string;
  site: string | null;
  /** Where it is, for a message: "thumbnail #4". */
  label: string;
  replaces?: ThumbSave["replaces"];
  /** The person's yes to paying again (lib/ai/paid-images). */
  tryAgain?: string | null;
  /** Checked just before each request is sent. Once it's sent, it runs to its end. */
  signal?: AbortSignal;
}

/** Something a person has to put right, or say yes to, before any more is made. */
export interface ThumbProblem {
  code: string;
  message: string;
  token?: string;
  /** The last request was sent, and may have been charged for. */
  started: boolean;
}

export const problemOf = (err: PaidRefused): ThumbProblem => ({
  code: err.code,
  message: err.message,
  started: err.started,
  ...(err.token ? { token: err.token } : {}),
});

const MAX_SCREENSHOTS = 6;

/**
 * Build the ordered reference list the prompt describes — including ONLY references whose
 * bytes actually load.
 *
 * The prompt addresses references by position and the multipart builder silently drops any
 * that fail to resolve, so a missing file used to shift every later reference up a slot and
 * make the prompt describe the wrong image. With several people that is worse than before:
 * person 2's photo could be described as person 1. `photoOrdinals` records, per person,
 * which attached person-photo is theirs — or undefined when they have none.
 */
async function referencesFor(
  spec: ThumbSpec,
  templateCover?: string | null,
): Promise<{
  refs: string[];
  roles: string[];
  hasTemplate: boolean;
  photoOrdinals: (number | undefined)[];
  screenshots: number;
}> {
  const refs: string[] = [];
  const roles: string[] = [];

  const hasTemplate = !!templateCover && (await referenceLoads(templateCover));
  if (hasTemplate) {
    refs.push(templateCover!);
    roles.push("template (style only)");
  }

  const persons = spec.persons ?? [];
  const photoOrdinals: (number | undefined)[] = [];
  let attachedPhotos = 0;
  for (const person of persons) {
    const ref = person.imageRef;
    if (ref && (await referenceLoads(ref))) {
      refs.push(ref);
      roles.push(`person ${photoOrdinals.length + 1}`);
      photoOrdinals.push(attachedPhotos);
      attachedPhotos++;
    } else {
      photoOrdinals.push(undefined);
    }
  }

  let screenshots = 0;
  for (const shot of spec.extras.screenshots.filter(Boolean).slice(0, MAX_SCREENSHOTS)) {
    if (await referenceLoads(shot)) {
      refs.push(shot);
      roles.push(`screenshot ${screenshots + 1}`);
      screenshots++;
    }
  }

  return { refs, roles, hasTemplate, photoOrdinals, screenshots };
}

export async function renderVariants(opts: {
  spec: ThumbSpec;
  templateCover?: string | null;
  count?: number;
  /** Continue numbering when regenerating a single variant. */
  startIdx?: number;
  /** Override the compositional hints (used by "customise this one"). */
  hints?: string[];
  /** Free-text direction from the Customise panel, appended after everything else. */
  extraDirection?: string;
  /** Extra reference images supplied by the Customise panel (e.g. the variant itself). */
  extraReferences?: string[];
  /**
   * Keeps each paid image until it's saved, so it can't be lost. Use it through ./paint.ts, which also
   * makes sure that a project's images are only paid for once. It ends at the first `problem`.
   */
  keep?: KeepFor;
}): Promise<{ results: RenderResult[]; errors: string[]; provider: string; model: string; problem?: ThumbProblem }> {
  const count = Math.min(Math.max(opts.count ?? opts.spec.variationCount ?? 3, 1), MAX_VARIATIONS);
  const { refs, roles, hasTemplate, photoOrdinals, screenshots } = await referencesFor(
    opts.spec,
    opts.templateCover,
  );
  const hints = opts.hints ?? VARIANT_HINTS.slice(0, count);

  // Which model, and can it take references at all? Resolved once per batch.
  const { models } = await listImageModels({ referenceOnly: false });
  const chosen = models.find((m) => m.id === opts.spec.modelId);
  const provider = chosen?.provider ?? opts.spec.provider ?? "openai";

  const allRefs = [...refs, ...(opts.extraReferences ?? [])];
  const allRoles = [...roles, ...(opts.extraReferences ?? []).map(() => "this variation (edit)")];
  const size = sizeForRatio(opts.spec.aspectRatio || "16:9");

  // Only send a setting the model actually accepts — an unsupported enum value is a 400,
  // and silently sending nothing is how everything ended up at maximum fidelity.
  const quality = chosen?.qualities?.includes(opts.spec.quality) ? opts.spec.quality : undefined;
  const resolution = chosen?.resolutions?.includes(opts.spec.resolution)
    ? opts.spec.resolution
    : undefined;

  const meta: VariantMeta = {
    model: opts.spec.modelId,
    provider,
    aspectRatio: opts.spec.aspectRatio || "16:9",
    size,
    quality: quality ?? resolution ?? "model default",
    references: allRefs,
    referenceRoles: allRoles,
  };

  const results: RenderResult[] = [];
  const errors: string[] = [];

  // Sequential on purpose: these are slow, expensive calls and a burst of parallel image
  // requests is the fastest way to hit a rate limit and lose the whole batch.
  for (let i = 0; i < count; i++) {
    const prompt = buildThumbPrompt(opts.spec, {
      hasTemplate,
      photoOrdinals,
      // What was actually attached, not what was requested — the prompt claiming more
      // inset panels than were sent produces invented ones.
      screenshotCount: screenshots,
      variantHint: hints[i % hints.length],
      extraDirection: opts.extraDirection,
    });
    const idx = (opts.startIdx ?? 0) + i;
    const viaOpenRouter = {
      model: opts.spec.modelId,
      prompt,
      references: allRefs,
      aspectRatio: opts.spec.aspectRatio || "16:9",
      n: 1,
      maxReferences: chosen?.maxReferences ?? 4,
      quality,
      resolution,
    };
    const viaOpenAI = {
      prompt,
      size,
      // gpt-image-2 takes auto|low|medium|high; "auto" is not a GenQuality here.
      quality: (quality === "low" || quality === "medium" || quality === "high"
        ? quality
        : "medium") as "low" | "medium" | "high",
      references: allRefs,
      store: "thumb" as const,
      n: 1,
    };
    try {
      if (opts.keep) {
        const { projectId, site, label, replaces = null, tryAgain, signal } = opts.keep;
        const kept = await payForImage<ThumbSave>(
          {
            owner: { tool: "thumb", id: projectId },
            site,
            label,
            request: requestKey([provider, provider === "openrouter" ? viaOpenRouter : viaOpenAI]),
            save: { idx, prompt, meta, replaces },
            tryAgain,
          },
          async (beforeSend) =>
            provider === "openrouter"
              ? requestOpenRouterImages(viaOpenRouter, beforeSend)
              : (await requestImages(viaOpenAI, beforeSend)).map((bytes) => ({ bytes, link: null, mime: "image/png" })),
          () => {
            if (signal?.aborted) throw new Error("Stopped before it was sent.");
          },
        );
        results.push({ idx, imageUrl: "", prompt, meta, kept });
        continue;
      }
      const { urls } = provider === "openrouter" ? await generateOpenRouterImages(viaOpenRouter) : await generateImages(viaOpenAI);
      if (urls[0]) results.push({ idx, imageUrl: urls[0], prompt, meta });
    } catch (err) {
      if (err instanceof PaidRefused) {
        errors.push(`Variation ${idx + 1}: ${err.message}`);
        return { results, errors, provider, model: opts.spec.modelId, problem: problemOf(err) };
      }
      // One refusal or timeout must not lose the variants that already succeeded, and the
      // message is kept WHOLE — the useful half of an upstream error is usually past the
      // 200th character.
      errors.push(`Variation ${idx + 1}: ${(err as Error).message}`);
    }
  }

  return { results, errors, provider, model: opts.spec.modelId };
}
