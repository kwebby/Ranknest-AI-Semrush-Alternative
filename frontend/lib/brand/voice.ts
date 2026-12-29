/**
 * The LLM pass of a brand build: reverse-engineer the brand's voice from its own
 * website copy, name the extracted palette, and spot robotic phrasing the site
 * already uses (so the linter blocks it for that brand specifically).
 *
 * Every part of this degrades: with no AI key configured — or on any error/parse
 * failure — we return EMPTY_VOICE and the plain robotic-word list, so a build still
 * completes and produces colors, fonts, tokens and a design.md.
 *
 * The prompt's JSON contract is what the parser below expects. Server-only.
 */

import { activeConfig, complete } from "@/lib/ai/provider";
import { lintText, ROBOTIC_WORDS } from "./lint";
import type { BrandColor, BrandColors, BrandVoice, SiteCapture } from "./types";

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const EMPTY_VOICE: BrandVoice = {
  summary: "",
  tone: [],
  casing: "Headlines in sentence case; body in sentence case.",
  sentenceShape: "Clear, concise sentences.",
  person: "neutral",
  emoji: "Used sparingly.",
  do: [],
  dont: [],
  headlines: [],
};

/** A friendly name + role the model assigns to one extracted hex. */
interface ColorName {
  hex: string;
  name: string;
  role: string;
}

interface VoicePayload {
  oneLiner?: unknown;
  companyContext?: unknown;
  voice?: Partial<Record<keyof BrandVoice, unknown>>;
  visualMood?: unknown;
  iconography?: unknown;
  colorNames?: unknown;
  roboticWords?: unknown;
}

export interface AuthoredVoice {
  oneLiner: string;
  companyContext: string;
  voice: BrandVoice;
  visualMood: string;
  iconography: string;
  colorNames: ColorName[];
  /** Global robotic words + anything robotic found in THIS site's copy. */
  bannedWords: string[];
  /** "openrouter:anthropic/claude-…" or null when no model was configured. */
  model: string | null;
}

/**
 * Pull the first balanced {...} out of a model response. Handles ```json fences and
 * trailing prose, and tracks string/escape state so a brace inside a quoted headline
 * doesn't close the object early.
 */
function parseJsonObject(text: string): VoicePayload | null {
  let body = text.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();

  const start = body.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(body.slice(start, i + 1)) as VoicePayload;
      } catch {
        break;
      }
    }
  }
  return null;
}

export async function authorBrandVoice(
  property: string,
  capture: SiteCapture,
  copy: string,
): Promise<AuthoredVoice> {
  const config = await activeConfig();

  const palette = [
    ...capture.colors.brand.map((c) => `${c.hex} (brand)`),
    ...capture.colors.semantic.map((c) => `${c.hex} (${c.role})`),
    ...capture.colors.neutrals.slice(0, 4).map((c) => `${c.hex} (neutral)`),
  ].join(", ");
  const fonts = capture.fonts.families.map((f) => f.family).join(", ") || capture.fonts.sans;

  // robotic words the site ITSELF uses — structural tells aren't words, so drop them
  const roboticInCopy = lintText(copy)
    .matches.filter((m) => m.category !== "Structural tell")
    .map((m) => m.word);

  let payload: VoicePayload | null = null;
  if (config) {
    const prompt = `BRAND: ${property}
Page title: ${capture.title}
Meta: ${capture.description}
Palette (most-used → least): ${palette || "n/a"}
Fonts: ${fonts}

WEBSITE COPY SAMPLE (verbatim):
"""${copy.slice(0, 6000)}"""

Return ONLY this JSON:
{
  "oneLiner": string,  // one punchy sentence describing the product, in the brand's own register
  "companyContext": string,  // 2-4 sentences: what the company/product is, who it is for
  "voice": {
    "summary": string,  // 1-2 sentences on the personality
    "tone": string[],   // 3-6 adjectives
    "casing": string,   // headline / eyebrow / CTA / body casing conventions you observe
    "sentenceShape": string,  // sentence rhythm/length patterns
    "person": string,   // "you-first" | "we-first" | "neutral"
    "emoji": string,    // emoji usage policy you observe
    "do": string[],     // 4-6 concrete dos
    "dont": string[],   // 4-6 concrete donts
    "headlines": string[]  // 3-6 REAL on-brand headlines quoted/derived from the copy
  },
  "visualMood": string,  // 1-3 sentences: imagery mood, color usage, light/dark
  "iconography": string, // 1-2 sentences on icon/emoji style
  "colorNames": [ { "hex": string, "name": string, "role": string } ],  // friendly names for the palette hexes above
  "roboticWords": string[]  // any AI/robotic cliché words or phrases you spot in the copy
}`;

    try {
      const answer = await complete(
        [
          {
            role: "system",
            content:
              "You are a senior brand strategist and copy director. You reverse-engineer a brand's identity from its website copy and design tokens. Be specific and evidence-based — quote real phrasing patterns you see. Output strictly valid JSON, no prose outside it.",
          },
          { role: "user", content: prompt },
        ],
        { maxTokens: 2600, temperature: 0.5 },
      );
      payload = answer ? parseJsonObject(answer) : null;
    } catch {
      payload = null;
    }
  }

  const raw = payload?.voice ?? {};
  const voice: BrandVoice = payload
    ? {
        summary: str(raw.summary) || EMPTY_VOICE.summary,
        tone: strings(raw.tone),
        casing: str(raw.casing) || EMPTY_VOICE.casing,
        sentenceShape: str(raw.sentenceShape) || EMPTY_VOICE.sentenceShape,
        person: str(raw.person) || "neutral",
        emoji: str(raw.emoji) || EMPTY_VOICE.emoji,
        do: strings(raw.do),
        dont: strings(raw.dont),
        headlines: strings(raw.headlines),
      }
    : EMPTY_VOICE;

  const colorNames = (Array.isArray(payload?.colorNames) ? payload.colorNames : [])
    .map((c) => {
      const entry = c as Partial<ColorName>;
      return { hex: str(entry.hex), name: str(entry.name), role: str(entry.role) };
    })
    .filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex) && c.name);

  const bannedWords = Array.from(
    new Set([
      ...ROBOTIC_WORDS,
      ...roboticInCopy.map((w) => w.toLowerCase()),
      ...strings(payload?.roboticWords).map((w) => w.toLowerCase()),
    ]),
  );

  return {
    oneLiner: str(payload?.oneLiner) || capture.description || capture.title,
    companyContext: str(payload?.companyContext),
    voice,
    visualMood: str(payload?.visualMood),
    iconography: str(payload?.iconography),
    colorNames,
    bannedWords,
    model: config ? `${config.provider}:${config.model}` : null,
  };
}

/**
 * Fold the model's friendly names back onto the extracted palette. A suggested role
 * only wins when the swatch has none and the suggestion is short enough to be a role
 * word rather than a sentence.
 */
export function applyColorNames(colors: BrandColors, named: ColorName[]): BrandColors {
  const byHex = new Map(named.map((c) => [c.hex.toLowerCase(), c]));
  const merge = (c: BrandColor): BrandColor => {
    const hit = byHex.get(c.hex.toLowerCase());
    if (!hit) return c;
    const role = c.role || (hit.role && hit.role.length <= 16 ? hit.role : c.role);
    return { ...c, name: hit.name || c.name, role };
  };
  return {
    ...colors,
    brand: colors.brand.map(merge),
    neutrals: colors.neutrals.map(merge),
    semantic: colors.semantic.map(merge),
  };
}
