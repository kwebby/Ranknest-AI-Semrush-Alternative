/**
 * Feature detectors. A draft is measured exactly the way the study's posts were (./model.data):
 * where the two disagree, the lift number stops meaning anything, so don't change a pattern alone.
 *
 * Pure functions, client-safe.
 */

import type { XDraftInput } from "./types";

/** The study's own emoji range. */
const EMOJI =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}]/gu;

/** A thread's opener by its words. A text over 900 characters counts too, in detectFeatures. */
const THREAD_MARK =
  /(🧵|\bthread\b|\ba thread\b|^\s*1[/.)]|\b1\/\d+\b|\bmega[- ]?thread\b|\bbookmark this\b.*\bthread\b)/im;

/** Reply-gate and comment-to-get bait. */
const GIVEAWAY =
  /\b(comment|reply|drop) ["“']?([a-z0-9 ]{1,15})["”']?\b.*\b(and i'?ll|i will|to get|for (the|a) (free|copy))|\bmust (be )?follow\b|\brepost (this )?(and|to)\b/is;

/**
 * Named AI tools. The corpus fitted `tool_named` on a 2026 AI-news vocabulary, so this list is
 * deliberately generic-but-current: naming a concrete tool is the behaviour being measured, not
 * naming any specific one.
 */
const TOOLS =
  /\b(chatgpt|gpt-?[45]|claude|opus|sonnet|haiku|gemini|grok|llama|mistral|midjourney|sora|veo|runway|perplexity|cursor|copilot|v0|replit|lovable|n8n|langchain|ollama|deepseek|qwen|flux|stable diffusion)\b/i;

const openingLine = (text: string): string => (text.split("\n")[0] ?? "").trim();

/** Non-empty lines, used for both the single-line test and thread-shape heuristics. */
export function lines(text: string): string[] {
  return text.split("\n");
}

export function countEmoji(text: string): number {
  return (text.match(EMOJI) ?? []).length;
}

export function countHashtags(text: string): number {
  return (text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length;
}

export function countMentions(text: string): number {
  return (text.match(/(^|\s)@[A-Za-z0-9_]{1,15}\b/g) ?? []).length;
}

/**
 * Which gated features are present in this draft.
 *
 * Keys match `model.data.ts` exactly; an unknown key here is simply never scored, so adding a
 * detector is safe but renaming one silently drops the feature.
 */
export function detectFeatures(input: XDraftInput): Set<string> {
  const text = input.text ?? "";
  const hook = openingLine(text);
  const on = new Set<string>();

  if (!text.includes("\n") && text.trim().length > 0) on.add("single_line");
  if (TOOLS.test(hook)) on.add("tool_named");
  if (hook.includes(":")) on.add("colon_in_hook");
  if (/\d/.test(hook)) on.add("numeral_in_hook");
  if (/\b[A-Z]{3,}\b/.test(hook)) on.add("allcaps_word");
  if (hook.split(/\s+/).filter(Boolean).length <= 10) on.add("hook_le_10_words");
  if ((input.externalUrls ?? []).length > 0) on.add("ext_link");
  if ((input.mediaCount ?? 0) > 0) on.add("media_present");
  if (GIVEAWAY.test(text)) on.add("engagement_bait");
  if (input.isThread || THREAD_MARK.test(text) || text.length > 900) on.add("thread");
  if (countHashtags(text) > 0) on.add("hashtag");
  if (countEmoji(text) >= 4) on.add("emoji_4plus");

  return on;
}

/**
 * Detectors that overlap enough that multiplying them double-counts one behaviour.
 *
 * The corpus fitted each feature independently against everything else, so a short numbered
 * hook is counted by BOTH `hook_le_10_words` and `numeral_in_hook`.
 * Multiplying them would punish a single choice twice. Only the strongest member of a family is applied; the rest are reported as superseded.
 */
export const FAMILIES: Record<string, string[]> = {
  hook_brevity: ["hook_le_10_words", "numeral_in_hook"],
};
