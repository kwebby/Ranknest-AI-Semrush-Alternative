/**
 * Carousel domain types + the ratio table.
 *
 * Pure data/types — safe to import on client or server.
 */

export type CarouselRatio = "1:1" | "4:5" | "9:16";
export type GenQuality = "low" | "medium" | "high";
export type SlideRole = "hook" | "body" | "cta";
/** "research" is legacy — the flag `CarouselSource.research` is what the UI sets now. */
export type SourceKind = "topic" | "url" | "youtube" | "pdf" | "research";
/** "brand-brain" is the stored value for Brand Voice — saved jobs and presets use it. */
export type BrandSource = "none" | "brand-brain" | "custom";

/** Output sizes per aspect ratio. `gen` is the size handed to gpt-image-2. */
export const RATIO_DIMS: Record<CarouselRatio, { w: number; h: number; gen: string; label: string; hint: string }> = {
  "4:5": { w: 1080, h: 1350, gen: "1024x1280", label: "Portrait · 4:5", hint: "Best for feed carousels" },
  "1:1": { w: 1080, h: 1080, gen: "1024x1024", label: "Square · 1:1", hint: "Classic square" },
  "9:16": { w: 1080, h: 1920, gen: "1024x1792", label: "Story · 9:16", hint: "Stories / Reels cover" },
};

/** A look to generate a carousel in: one that comes with the app (templates.ts), or one the user added. */
export interface CarouselTemplate {
  /** "bold-editorial-notes", or "u-1a2b3c4d" for one the user added. Saved carousels keep it as `presetId`. */
  id: string;
  name: string;
  /** How many pictures it has, its cover included. */
  slides: number;
  /** The closest kind of design (CAROUSEL_PRESETS), e.g. "bold-editorial". Absent on some saved templates. */
  preset?: string;
  topic: string;
  hook: string;
  style: string;
  colors: string[];
  /** Authored gpt-image-2 style directive for the COVER slide. */
  imagePrompt: string;
  /** Style directive for INNER/content slides (falls back to imagePrompt). */
  bodyPrompt?: string;
  cover: string | null;
  /** True for templates the user uploaded (they get a delete affordance). */
  custom?: boolean;
}

export interface BrandConfig {
  source: BrandSource;
  colors: string[];
  property?: string | null;
  theme?: "light" | "dark" | null;
  fontHeading?: string;
  fontBody?: string;
  logoUrl?: string | null;
  /** Filled in from the Brand Voice when `source` is "brand-brain". */
  brandName?: string;
  /**
   * "brand-brain" only: `colors` is the user's whole choice, even when empty, so resolveBrand
   * does not fill in the Brand Voice's palette (AI chat: a brand's voice, fonts and logo with the
   * style default's colours, no template picked).
   */
  colorsChosen?: boolean;
}

export interface CreditConfig {
  handle: string;
  website: string;
  showOnAll: boolean;
}

/** A citation gathered while researching the source material. */
export interface SourceLink {
  title: string;
  url: string;
}

export interface CarouselSource {
  kind: SourceKind;
  topic: string;
  url?: string;
  fileUrl?: string;
  fileName?: string;
  /** Everything read/researched, flattened to markdown and truncated to 12k chars. */
  digest?: string;
  sources?: SourceLink[];
  research?: boolean;
  /** Overrides the chosen template's authored prompts. */
  styleOverride?: string;
  bodyStyleOverride?: string;
  /** Palette carried from a user template, so its colors survive without a lookup. */
  templateColors?: string[];
  /**
   * True when `topic` was filled in from the page/video/PDF title because the user typed
   * none — it is then somebody else's words, which the Brain must not keep. Absent on docs
   * made before it was recorded.
   */
  topicFromSource?: boolean;
}

/** What a slide's image was made from (made-from.ts). */
export interface MadeFrom {
  /** The slide's exact text when the image was asked for. */
  headline: string;
  body: string;
  visual: string;
  /** Stands for that text and everything else that decides the image, such as its style, brand, size and model. */
  request: string;
}

export interface CarouselSlide {
  id: string;
  index: number;
  role: SlideRole;
  headline: string;
  body: string;
  /** Short art-direction note, e.g. "huge red number 1". */
  visual: string;
  imagePrompt: string;
  imageUrl: string | null;
  /** What `imageUrl` was made from. Images from before this was recorded don't have it. */
  madeFrom?: MadeFrom | null;
  /** A user photo to feature in this slide's generated image. */
  refImage?: string | null;
  status: "draft" | "ready" | "error";
  error?: string | null;
}

export interface CarouselDoc {
  id: string;
  seq: number;
  property: string | null;
  title: string;
  /** The chosen template's id, or "". A template that no longer exists leaves the carousel as it is. */
  presetId: string;
  ratio: CarouselRatio;
  slideCount: number;
  quality: GenQuality;
  /** Which image model paints the slides. Defaults to gpt-image-2 on the user's OpenAI key. */
  modelId?: string;
  /** "openai" talks to OpenAI directly; "openrouter" goes via the unified Image API. */
  provider?: "openai" | "openrouter";
  source: CarouselSource;
  brand: BrandConfig;
  credit: CreditConfig;
  slides: CarouselSlide[];
  createdAt?: string;
  updatedAt?: string;
}
