/**
 * Turn a folder of uploaded slide images into a saved, reusable carousel template.
 *
 * The vision model is shown TWO slides — the cover and a middle slide — because a
 * carousel has two distinct layouts: the giant-headline cover and the structured
 * explainer body. Analyzing only the cover produced templates whose inner slides all
 * came out looking like covers, so `imagePrompt` and `bodyPrompt` are authored separately.
 *
 * Server-only.
 */

import { analyzeImages } from "@/lib/ai/vision";
import { CAROUSEL_PRESETS } from "./templates";
import { saveTemplate, type SavedTemplate } from "./templates-store";

export type IngestInput = {
  id: string;
  name: string;
  /** Slide image references in display order — the first one is the cover. */
  slidePaths: string[];
};

/** The shape the vision model is asked to return. Every field is defended at the use site. */
type AnalysisJson = {
  topic?: string;
  hook?: string;
  style?: string;
  colors?: unknown;
  preset?: string;
  imagePrompt?: string;
  bodyPrompt?: string;
};

function parseJsonObject(raw: string): AnalysisJson | null {
  const unfenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? raw;
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(unfenced.slice(start, end + 1)) as AnalysisJson;
  } catch {
    return null;
  }
}

export async function ingestTemplate(
  input: IngestInput,
  onPhase?: (phase: string) => void,
): Promise<SavedTemplate> {
  const cover = input.slidePaths[0];
  // a middle slide represents the body layout; with <3 slides just take the last one
  const midIndex = input.slidePaths.length >= 3 ? Math.floor(input.slidePaths.length / 2) : input.slidePaths.length - 1;
  const body = input.slidePaths[Math.max(0, midIndex)] ?? cover;

  onPhase?.("Analyzing slides");
  const userPrompt = `Analyze this carousel's design and return ONLY a JSON object:
{
 "topic": "3-8 words on what it's about",
 "hook": "the cover's main headline text, verbatim",
 "style": "short archetype phrase, e.g. 'bold black type on off-white'",
 "colors": ["2-5 dominant hex colors, e.g. #111111"],
 "preset": "the single closest match from: ${CAROUSEL_PRESETS.join(", ")}",
 "imagePrompt": "a reusable 2-4 sentence gpt-image-2 STYLE directive that recreates the COVER design system (background, typography, palette, layout, decorative elements, mood) WITHOUT the specific words, so new cover slides can be generated in this exact look",
 "bodyPrompt": "a reusable 2-4 sentence gpt-image-2 STYLE directive for the INNER / CONTENT slide layout (cards / lists / numbers / diagram / etc.), clearly different from the bold cover, WITHOUT the specific words"
}`;

  let raw = "";
  try {
    raw = await analyzeImages(
      "You are a senior social-media designer cataloging an Instagram carousel into a reusable design template. Image 1 is the COVER / hook slide; image 2 (if present) is an INNER / CONTENT (explainer) slide. Return ONLY valid JSON, no prose.",
      userPrompt,
      body && body !== cover ? [cover, body] : [cover],
    );
  } catch (err) {
    throw new Error("vision_failed: " + (err as Error).message);
  }

  const analysis = parseJsonObject(raw) ?? {};
  const colors = Array.isArray(analysis.colors)
    ? analysis.colors.filter((c): c is string => typeof c === "string").slice(0, 6)
    : [];
  const imagePrompt =
    String(analysis.imagePrompt ?? "").trim() ||
    "Clean, modern, high-impact Instagram carousel cover — bold high-contrast typography, premium social design, perfectly spelled text.";
  const bodyPrompt = String(analysis.bodyPrompt ?? "").trim() || imagePrompt;

  onPhase?.("Saving template");
  const saved = await saveTemplate({
    id: input.id,
    name: input.name || String(analysis.topic ?? "Custom template"),
    topic: String(analysis.topic ?? ""),
    hook: String(analysis.hook ?? ""),
    style: String(analysis.style ?? "custom style"),
    colors,
    slides: input.slidePaths.length,
    cover,
    imagePrompt,
    bodyPrompt,
    preset: String(analysis.preset ?? "bold-editorial"),
  });
  if (!saved) throw new Error("database_unavailable");
  return saved;
}
