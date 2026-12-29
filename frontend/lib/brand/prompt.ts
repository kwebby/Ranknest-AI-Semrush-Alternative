/**
 * The bridge between Brand Voice and every AI writing feature.
 *
 * `brandPromptBlock()` renders the brand's voice, blocked words and design tokens as a
 * markdown preamble; `withBrandPrompt()` prepends it to an existing system prompt. Both
 * are best-effort: no property, no ready brain, no DB, or `applyVoice`/`applyBanned`
 * turned off all collapse to "" so the caller's prompt is used unchanged.
 *
 * The caller names the property. With none named there's no preamble. It used to take the only
 * ready brand, or the account's first property's, so one site's brand voice went into prompts
 * about another. The property selected in the app isn't used instead: AI chat can be working
 * for a different one. A name only ever reads that property's own brand.
 *
 * Server-only.
 */

import { effectiveBannedWords } from "./banned-words";
import { getBrandContext } from "./store";

/** The brand preamble, or "" when there is nothing brand-specific to say. */
export async function brandPromptBlock(property?: string | null): Promise<string> {
  if (!property) return "";
  const brand = await getBrandContext(property).catch(() => null);
  if (!brand) return "";

  const sections: string[] = [];

  if (brand.applyVoice && brand.voice && (brand.voice.summary || brand.voice.tone.length)) {
    const v = brand.voice;
    const lines = [
      `## Write in the ${brand.name} brand voice`,
      v.summary,
      v.tone.length ? `- Tone: ${v.tone.join(", ")}` : "",
      v.person ? `- Person: ${v.person}` : "",
      v.casing ? `- Casing: ${v.casing}` : "",
      v.sentenceShape ? `- Sentence shape: ${v.sentenceShape}` : "",
      v.do.length ? `- Do: ${v.do.slice(0, 5).join("; ")}` : "",
      v.dont.length ? `- Don't: ${v.dont.slice(0, 5).join("; ")}` : "",
    ].filter(Boolean);
    sections.push(lines.join("\n"));
  }

  if (brand.applyBanned) {
    const banned = effectiveBannedWords({
      bannedWords: brand.bannedWords,
      customWords: brand.customWords,
      allowedWords: brand.allowedWords,
    });
    if (banned.length) {
      sections.push(
        `## Avoid robotic / AI-tell words\nDo NOT use these words or phrases (rewrite around them with plainer language): ${banned
          .slice(0, 70)
          .join(", ")}.`,
      );
    }
  }

  if (brand.colors?.brand?.length || brand.fonts?.sans) {
    const primary = brand.colors?.brand?.[0]?.hex;
    const bits = [
      primary ? `primary ${primary}` : "",
      brand.colors?.signatureGradient ? `gradient ${brand.colors.signatureGradient}` : "",
      brand.fonts?.sans ? `font ${brand.fonts.sans}` : "",
    ].filter(Boolean);
    if (bits.length) {
      sections.push(`## Brand design tokens (use when producing any visual/HTML)\n${bits.join(" · ")}`);
    }
  }

  if (!sections.length) return "";

  return `# ${brand.name} brand voice — honor this identity

${sections.join("\n\n")}

Apply the brand voice when writing marketing or creative copy (posts, taglines, descriptions, ideas). Keep factual metadata, keyword lists, scores, and objective analysis accurate and neutral — but avoid the robotic words in ALL output.`;
}

/** Prepend the brand preamble to a system prompt, unchanged when there is no brand. */
export async function withBrandPrompt(prompt: string, property?: string | null): Promise<string> {
  const block = await brandPromptBlock(property);
  return block ? `${block}\n\n${prompt}` : prompt;
}
