/**
 * Thumb AI — shared shapes.
 *
 * Client-safe (no server imports): the library grid and the discover popup import these.
 */

/** Where a template came from. Fetched rows keep a link back to the source video. */
export type ThumbOrigin = "upload" | "youtube";

export interface ThumbTemplate {
  id: string;
  /** Natural key: the YouTube video id, or "upload-<uuid>" for a manual add. */
  sourceKey: string;
  origin: ThumbOrigin;
  name: string;
  channel?: string | null;
  topic?: string | null;
  style?: string | null;
  colors: string[];
  /** Serve URL for the image — never a public/ path; see lib/thumbs/files.ts. */
  cover: string;
  sourceUrl?: string | null;
  views?: number | null;
  /** Reusable gpt-image-2 style directive describing the design, not the words. */
  imagePrompt: string;
  createdAt: string;
}

/** One candidate in the "fetch top-performing videos" popup, before it is saved. */
export interface ThumbCandidate {
  videoId: string;
  title: string;
  channel?: string | null;
  /** Full-resolution i.ytimg.com URL. */
  thumbnail: string;
  videoUrl: string;
  views?: number | null;
  viewsLabel?: string | null;
  duration?: string | null;
  published?: string | null;
}


/* ─────────────────────────── the wizard spec ─────────────────────────── */

/**
 * Where an element sits in the frame — a full 3x3 grid.
 *
 * The values are `<row>-<col>` so they read the way the picker looks. The three original
 * column-only values ("left" / "center" / "right") are still accepted and mapped onto the
 * middle row by `normalisePosition`, so projects saved before the grid existed still open
 * with their placement intact.
 */
export type Position =
  | "top-left" | "top-center" | "top-right"
  | "center-left" | "center" | "center-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

/** Row-major, which is the order the 3x3 picker renders them in. */
export const POSITIONS: { v: Position; l: string; short: string }[] = [
  { v: "top-left", l: "Top left", short: "TL" },
  { v: "top-center", l: "Top centre", short: "TC" },
  { v: "top-right", l: "Top right", short: "TR" },
  { v: "center-left", l: "Centre left", short: "CL" },
  { v: "center", l: "Centre", short: "C" },
  { v: "center-right", l: "Centre right", short: "CR" },
  { v: "bottom-left", l: "Bottom left", short: "BL" },
  { v: "bottom-center", l: "Bottom centre", short: "BC" },
  { v: "bottom-right", l: "Bottom right", short: "BR" },
];

const LEGACY: Record<string, Position> = {
  left: "center-left",
  center: "center",
  centre: "center",
  right: "center-right",
};

/** Accepts anything previously stored and returns a valid grid cell. */
export function normalisePosition(value: string | undefined | null): Position {
  if (!value) return "center";
  if (POSITIONS.some((p) => p.v === value)) return value as Position;
  return LEGACY[value] ?? "center";
}

/**
 * The offered vocabularies.
 *
 * Every one of these renders in a real dropdown with an icon, plus a "Custom…" row that
 * reveals a text box — the values are suggestions, never a closed set, and whatever the
 * user types is stored and prompted verbatim.
 *
 * A native `datalist` was tried first and was the wrong control: it shows nothing until you
 * type, its affordance is a browser-dependent sliver, and on several it simply never opens.
 * Users reported it as "dropdowns not working", which is fair — it looked like a text box.
 *
 * Icons live in components/thumbs/icons.ts, keyed by value — NOT here. This module is
 * imported by server code (projects-store, generate), and hanging lucide-react off it would
 * drag the whole icon library into server bundles for no reason.
 */
export interface Choice {
  v: string;
  l: string;
}

export const EXPRESSIONS: Choice[] = [
  { v: "keep as in the photo", l: "Keep as in the photo" },
  { v: "shocked", l: "Shocked" },
  { v: "excited", l: "Excited" },
  { v: "laughing", l: "Laughing" },
  { v: "serious", l: "Serious" },
  { v: "confused", l: "Confused" },
  { v: "thinking", l: "Thinking" },
  { v: "confident", l: "Confident" },
  { v: "angry", l: "Angry" },
  { v: "curious", l: "Curious" },
  { v: "smug", l: "Smug" },
  { v: "exhausted", l: "Exhausted" },
];

export const CLOTHING: Choice[] = [
  { v: "keep as in the photo", l: "Keep as in the photo" },
  { v: "casual t-shirt", l: "Casual t-shirt" },
  { v: "hoodie", l: "Hoodie" },
  { v: "smart shirt", l: "Smart shirt" },
  { v: "suit and tie", l: "Suit and tie" },
  { v: "lab coat", l: "Lab coat" },
  { v: "sportswear", l: "Sportswear" },
  { v: "high-vis workwear", l: "High-vis workwear" },
  { v: "chef whites", l: "Chef whites" },
  { v: "denim jacket", l: "Denim jacket" },
];

export const FONT_STYLES: Choice[] = [
  { v: "bold", l: "Bold sans" },
  { v: "italic", l: "Bold italic" },
  { v: "comic", l: "Comic" },
  { v: "editorial", l: "Editorial serif" },
  { v: "condensed", l: "Condensed caps" },
  { v: "handwritten", l: "Handwritten" },
];

export const STYLE_PRESETS: Choice[] = [
  { v: "photoreal", l: "Photoreal" },
  { v: "3d", l: "3D render" },
  { v: "hypersaturated", l: "Hyper-saturated" },
  { v: "minimal", l: "Minimal editorial" },
  { v: "gaming", l: "Gaming" },
  { v: "documentary", l: "Documentary" },
  { v: "cartoon", l: "Cartoon" },
];

export const ACCESSORIES: Choice[] = [
  { v: "arrow pointing at the subject", l: "Arrow" },
  { v: "red circle highlight", l: "Red circle" },
  { v: "glowing outline around the subject", l: "Glow outline" },
  { v: "money / cash", l: "Money" },
  { v: "trophy", l: "Trophy" },
  { v: "flames", l: "Flames" },
  { v: "explosion burst", l: "Explosion" },
  { v: "question marks", l: "Question marks" },
  { v: "before / after split", l: "Before / after" },
  { v: "countdown numbers", l: "Countdown" },
];

/** One person in the thumbnail. A thumbnail can hold several, each placed separately. */
export interface PersonSpec {
  /** Stable key for React lists and for removal. */
  id: string;
  /** Serve URL of the attached photo (/api/thumbs/file?name=…). */
  imageRef?: string | null;
  /** Shown next to the preview so the user knows which photo this is. */
  label?: string;
  expression: string;
  clothing: string;
  notes?: string;
  position: Position;
}

/**
 * Ways to make one word carry the whole thumbnail.
 *
 * These are all things a designer does by hand — a colour block behind the key word, a
 * marker circle, a glow — and gpt-image-2 renders them reliably WHEN NAMED CONCRETELY.
 * "emphasise this word" gets ignored; "set this word in white on a solid red block" does not.
 * The prompt text for each lives in lib/thumbs/prompt.ts.
 */
export const TEXT_TREATMENTS: Choice[] = [
  { v: "highlight", l: "Highlight block" },
  { v: "color", l: "Different colour" },
  { v: "glow", l: "Glow" },
  { v: "outline", l: "Thick outline" },
  { v: "underline", l: "Underline" },
  { v: "circle", l: "Circled" },
  { v: "marker", l: "Marker scribble" },
  { v: "box", l: "Boxed" },
  { v: "strikethrough", l: "Struck through" },
  { v: "gradient", l: "Gradient fill" },
  { v: "shadow", l: "Hard shadow" },
  { v: "arrow", l: "Arrow pointing to it" },
  { v: "torn", l: "Torn paper behind" },
  { v: "tape", l: "Tape strip behind" },
];

/** Whole-line looks, applied to every word rather than one. */
export const TEXT_EFFECTS: Choice[] = [
  { v: "none", l: "Plain" },
  { v: "outline", l: "Thick outline" },
  { v: "shadow", l: "Hard drop shadow" },
  { v: "glow", l: "Outer glow" },
  { v: "3d", l: "Extruded 3D" },
  { v: "chrome", l: "Chrome / metallic" },
  { v: "sticker", l: "Sticker cut-out" },
  { v: "neon", l: "Neon tube" },
  { v: "gradient", l: "Gradient fill" },
];

export const TEXT_CASES: Choice[] = [
  { v: "upper", l: "ALL CAPS" },
  { v: "title", l: "Title Case" },
  { v: "sentence", l: "Sentence case" },
  { v: "lower", l: "lowercase" },
];

/** One word or phrase singled out for its own treatment. */
export interface TextEmphasis {
  id: string;
  /** Which block it belongs to. */
  target: "headline" | "subtitle";
  /** The exact word(s), as typed in the line above. */
  text: string;
  treatment: string;
  /** Colour for the block / glow / underline. Empty means "pick from the palette". */
  color?: string;
}

export function newEmphasis(target: "headline" | "subtitle" = "headline"): TextEmphasis {
  return {
    id: Math.random().toString(36).slice(2, 10),
    target,
    text: "",
    treatment: "highlight",
    color: "",
  };
}

export interface BackgroundSpec {
  prompt: string;
}

export interface TextStyleSpec {
  font: string;
  colors: string[];
  position: Position;
  /** Whole-line look for the headline. */
  effect: string;
  textCase: string;
  /** Optional second line, set smaller beneath the headline. */
  subtitle: string;
  subtitleFont: string;
  subtitleEffect: string;
  /** Per-word treatments across both lines. */
  emphasis: TextEmphasis[];
}

export interface ExtrasSpec {
  accessories: string[];
  stylePreset: string;
  screenshots: string[];
  screenshotPosition: Position;
}

/**
 * Which parts of the design should be COPIED from the template rather than authored.
 *
 * The template is normally a style reference only — the prompt explicitly forbids copying
 * its text, people and subject matter, because a thumbnail that reproduces someone else's
 * content is not yours. These flags relax that per element, so you can say "keep this
 * headline treatment exactly" while still writing your own words.
 *
 * `headline` copies the TYPOGRAPHY, never the wording: your text, their treatment. Anything
 * else would produce a thumbnail advertising another creator's video.
 */
export interface MatchTemplate {
  headline: boolean;
  background: boolean;
  colors: boolean;
  layout: boolean;
  people: boolean;
}

export const MATCH_ELEMENTS: { k: keyof MatchTemplate; l: string; hint: string }[] = [
  { k: "headline", l: "Headline treatment", hint: "Same font, weight, case and effects — your words" },
  { k: "background", l: "Background", hint: "Reproduce the reference scene" },
  { k: "colors", l: "Colour palette", hint: "Take the palette from the reference" },
  { k: "layout", l: "Layout", hint: "Same arrangement of subject, text and space" },
  { k: "people", l: "Framing of people", hint: "Same pose and crop — your person" },
];

export function emptyMatch(): MatchTemplate {
  return { headline: false, background: false, colors: false, layout: false, people: false };
}

export interface ThumbSpec {
  title: string;
  templateId?: string | null;
  /** One entry per person. Empty means no people at all. */
  persons: PersonSpec[];
  background: BackgroundSpec;
  textStyle: TextStyleSpec;
  extras: ExtrasSpec;
  /** How many variations to render in one go. */
  variationCount: number;
  /** Which image model renders it — see lib/ai/image-models.ts. */
  modelId: string;
  /** "openai" talks to OpenAI directly; "openrouter" goes through the unified Image API. */
  provider: "openai" | "openrouter";
  /** Output shape. 16:9 unless the user changes it. */
  aspectRatio: string;
  /** Per-element "copy this from the template exactly". */
  matchTemplate: MatchTemplate;
  /**
   * Output fidelity. Which of these applies depends entirely on the chosen model — most
   * accept neither — so both are stored and only the supported one is ever sent.
   */
  quality: string;
  resolution: string;
}

/**
 * How one image was actually made.
 *
 * Recorded per variant, not read back off the project, because the project's settings move
 * on: change the model and regenerate one row, and the others were still made by the old
 * one. Without this the preview would confidently mislabel them.
 */
export interface VariantMeta {
  model?: string;
  provider?: string;
  aspectRatio?: string;
  size?: string;
  quality?: string;
  /** Serve URLs of the reference images sent, in the order they were sent. */
  references?: string[];
  /** What each reference was for, parallel to `references`. */
  referenceRoles?: string[];
}

export interface ThumbVariant {
  id: string;
  projectId: string;
  idx: number;
  imageUrl: string;
  prompt: string;
  meta: VariantMeta;
  parentId?: string | null;
  createdAt: string;
}

export interface ThumbProject {
  id: string;
  seq?: number;
  title: string;
  templateId?: string | null;
  spec: ThumbSpec;
  status: "draft" | "generating" | "ready" | "error";
  error?: string | null;
  variants: ThumbVariant[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Aspect ratios worth offering for a thumbnail. 16:9 is YouTube's own spec and the default;
 * the rest cover Shorts, square posts and wide banners made from the same design.
 */
export const ASPECT_RATIOS = [
  { v: "16:9", l: "16:9 — YouTube", w: 1536, h: 1024 },
  { v: "9:16", l: "9:16 — Shorts / Reels", w: 1024, h: 1536 },
  { v: "1:1", l: "1:1 — Square", w: 1024, h: 1024 },
  { v: "4:5", l: "4:5 — Portrait post", w: 1024, h: 1280 },
  { v: "21:9", l: "21:9 — Ultrawide", w: 1536, h: 640 },
];

export function sizeForRatio(ratio: string): string {
  const hit = ASPECT_RATIOS.find((r) => r.v === ratio) ?? ASPECT_RATIOS[0];
  return `${hit.w}x${hit.h}`;
}

export const MAX_PERSONS = 4;
export const MAX_VARIATIONS = 6;

export function newPerson(position: Position = "center-right"): PersonSpec {
  return {
    id: Math.random().toString(36).slice(2, 10),
    imageRef: null,
    label: "",
    expression: "keep as in the photo",
    clothing: "keep as in the photo",
    notes: "",
    position,
  };
}

export function emptySpec(): ThumbSpec {
  return {
    title: "",
    templateId: null,
    persons: [newPerson("center-right")],
    background: { prompt: "" },
    textStyle: {
      font: "bold",
      colors: [],
      position: "center-left",
      effect: "outline",
      textCase: "upper",
      subtitle: "",
      subtitleFont: "condensed",
      subtitleEffect: "none",
      emphasis: [],
    },
    extras: { accessories: [], stylePreset: "photoreal", screenshots: [], screenshotPosition: "center" },
    variationCount: 3,
    modelId: "gpt-image-2",
    provider: "openai",
    aspectRatio: "16:9",
    matchTemplate: emptyMatch(),
    // "medium" not "high": every render was going out at maximum fidelity, which is the
    // most expensive setting and overkill for something judged at 120px wide.
    quality: "medium",
    resolution: "",
  };
}
