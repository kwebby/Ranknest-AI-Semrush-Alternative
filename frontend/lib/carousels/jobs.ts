/**
 * In-process job registry for carousel creation. Reading the source and writing the
 * script are both slow (crawls, transcripts, an LLM call), so POST /api/carousels/job
 * returns a job id immediately and the client polls /api/carousels/status.
 *
 * Only the SCRIPT is produced here — images are generated one at a time afterwards via
 * POST /api/carousels/image, so the user sees slides appear progressively instead of
 * waiting minutes for the whole set.
 *
 * The map hangs off globalThis to survive Next's dev-mode module reloading, and is
 * pruned so a server left running can't accumulate finished jobs forever.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { getBrain } from "@/lib/brand/store";
import { recordCarousel } from "@/lib/brain/activity";
import { resolveSource } from "./source";
import { generateSlides } from "./script";
import { createCarousel } from "./store";
import type {
  BrandConfig,
  CarouselDoc,
  CarouselRatio,
  CarouselSource,
  CreditConfig,
  GenQuality,
} from "./types";

export type CarouselJobInput = {
  /** Image model for the slides; absent means gpt-image-2 on the OpenAI key. */
  modelId?: string;
  provider?: "openai" | "openrouter";
  property: string | null;
  title: string;
  presetId: string;
  ratio: CarouselRatio;
  slideCount: number;
  quality: GenQuality;
  source: CarouselSource;
  brand: BrandConfig;
  credit: CreditConfig;
};

export type CarouselJobState = {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  /** Steps completed out of `total` — drives the progress bar. */
  done: number;
  total: number;
  startedAt: number;
  doc?: CarouselDoc;
  carouselId?: string;
  error?: string;
  finishedAt?: number;
};

/**
 * Fill a "brand-brain" brand config from the saved Brand Voice. Explicit user choices
 * always win — every field only fills in where the config left a hole (colours too: AI
 * chat's setup card can pair a Brand Voice with a palette the user picked, or with none:
 * `colorsChosen`).
 *
 * The Brand Voice is the one the config names (`brand.property`) — AI chat lets the user
 * pick another of their own properties' brands — else the carousel's own property. The
 * voice in the script already read `brand.property` (script.ts brandVoiceBlock); had the
 * colours, fonts and logo kept reading the job's property, a picked brand would write in its
 * own voice and paint in this site's colours.
 */
export async function resolveBrand(brand: BrandConfig, property: string | null): Promise<BrandConfig> {
  const from = brand.property || property;
  if (brand.source !== "brand-brain" || !from) return brand;
  const brain = await getBrain(from).catch(() => null);
  if (!brain) return brand;

  // brand colors first, plus a single neutral to give the palette a background
  const colors = [...(brain.colors?.brand ?? []), ...(brain.colors?.neutrals ?? []).slice(0, 1)]
    .map((c) => c.hex)
    .filter(Boolean)
    .slice(0, 5);
  const bodyFamily = brain.fonts?.families?.find((family) => family.role === "body")?.family;

  return {
    ...brand,
    brandName: brand.brandName || brain.name,
    colors: brand.colors?.length || brand.colorsChosen ? brand.colors : colors.length ? colors : brand.colors,
    fontHeading: brand.fontHeading || brain.fonts?.sans || undefined,
    fontBody: brand.fontBody || bodyFamily || brain.fonts?.sans || undefined,
    logoUrl: brand.logoUrl ?? brain.logoUrl ?? null,
  };
}

const globalStore = globalThis as typeof globalThis & {
  __seofyCarouselJobs?: Map<string, CarouselJobState>;
};

function jobs(): Map<string, CarouselJobState> {
  if (!globalStore.__seofyCarouselJobs) globalStore.__seofyCarouselJobs = new Map();
  return globalStore.__seofyCarouselJobs;
}

/** Above 40 entries, drop the oldest FINISHED jobs back down to ~30. Running jobs are never evicted. */
function prune(): void {
  const map = jobs();
  if (map.size < 40) return;
  const evictable = [...map.values()]
    .filter((j) => j.status !== "running")
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    .slice(0, map.size - 30);
  for (const job of evictable) map.delete(job.id);
}

/** Kick off carousel creation and return the job id. Deliberately NOT awaited. */
export function startCarouselJob(input: CarouselJobInput): string {
  const id = randomUUID();
  const state: CarouselJobState = {
    id,
    status: "running",
    phase: "Starting",
    done: 0,
    total: 3,
    startedAt: Date.now(),
  };
  jobs().set(id, state);
  prune();

  runJob(input, state)
    .then((doc) => {
      state.doc = doc;
      state.carouselId = doc.id;
      state.status = "done";
      state.phase = "Ready";
      state.done = 3;
      state.finishedAt = Date.now();
    })
    .catch((err: Error) => {
      state.status = "error";
      state.error = err.message || "carousel_failed";
      state.finishedAt = Date.now();
    });

  return id;
}

async function runJob(input: CarouselJobInput, state: CarouselJobState): Promise<CarouselDoc> {
  state.phase = "Reading source";
  state.done = 0;
  // resolveSource pushes finer-grained labels ("Transcribing video", …) as it works
  const resolved = await resolveSource(input.source, (phase) => {
    state.phase = phase;
  });
  // resolveSource falls back to the page/video title when no topic was typed; say so, so the
  // Brain can tell the user's words from the source's.
  const source: CarouselSource = { ...resolved, topicFromSource: !input.source.topic?.trim() };

  state.phase = "Writing slide scripts";
  state.done = 1;
  const brand = await resolveBrand(input.brand, input.property);
  const slides = await generateSlides({
    presetId: input.presetId,
    ratio: input.ratio,
    slideCount: input.slideCount,
    source,
    brand,
    credit: input.credit,
  });

  state.phase = "Saving";
  state.done = 2;
  const title = input.title?.trim() || source.topic || "Untitled carousel";
  const doc = await createCarousel({
    property: input.property,
    title,
    presetId: input.presetId,
    ratio: input.ratio,
    quality: input.quality,
    source,
    brand,
    credit: input.credit,
    slides,
    modelId: input.modelId,
    provider: input.provider,
  });
  if (!doc) throw new Error("database_unavailable");
  // The carousel's node in its property's Brain; slide renders and edits refresh it.
  recordCarousel(doc);
  return doc;
}

export function getCarouselJob(id: string): CarouselJobState | null {
  return jobs().get(id) ?? null;
}
