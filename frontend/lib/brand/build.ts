/**
 * Build a Brand Voice profile end to end: capture the site → read its copy → have the model
 * author the voice → render design.md + tokens → save.
 *
 * Four progress phases, reported through the callback so /api/brand/build can stream
 * status. The row is flipped to "building" as soon as we know the display name and to
 * "error" (with the message) if anything throws — the UI reads status straight off the
 * row, so a crashed build never leaves it stuck.
 *
 * Server-only.
 */

import { fetchPage } from "@/lib/kb/fetch";
import { siteOrigin } from "@/lib/kb/discover";
import { captureSite } from "./capture";
import { renderDesignMd } from "./export";
import { markBuilding, markError, saveBrain } from "./store";
import { applyColorNames, authorBrandVoice } from "./voice";
import type { BrandBuildProgress, BrandBuildResult } from "./types";

/**
 * Prefer the part of the <title> before the first separator ("Acme — Do more" → "Acme").
 * Anything implausibly short or long is a tagline, not a name, so fall back to the
 * capitalised domain label.
 */
function deriveName(property: string, title: string | undefined): string {
  const head = (title || "").split(/[|–—\-:·]/)[0].trim();
  if (head && head.length >= 2 && head.length <= 40) return head;
  const host = siteOrigin(property)
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(".")[0];
  // siteOrigin returns "" for a non-website property; fall back to the raw siteUrl
  // rather than emitting an empty brand name.
  if (!host) return property;
  return host.charAt(0).toUpperCase() + host.slice(1);
}

export async function buildBrandBrain(
  property: string,
  onProgress?: (progress: BrandBuildProgress) => void,
): Promise<BrandBuildResult> {
  const startedAt = Date.now();
  const url = siteOrigin(property);

  onProgress?.({ phase: "Capturing site (screenshot + styles)", done: 0, total: 4 });
  const capture = await captureSite(property);
  const name = deriveName(property, capture.title);
  await markBuilding(property, name);

  try {
    onProgress?.({ phase: "Reading content", done: 1, total: 4 });
    // homepage copy is nice-to-have: the voice pass still runs on title + meta alone
    const page = await fetchPage(url).catch(() => null);
    const copy = [capture.title, capture.description, page?.markdown ?? ""].filter(Boolean).join("\n\n");

    onProgress?.({ phase: "Authoring brand voice", done: 2, total: 4 });
    const authored = await authorBrandVoice(property, capture, copy);
    const colors = applyColorNames(capture.colors, authored.colorNames);

    onProgress?.({ phase: "Rendering design.md + tokens", done: 3, total: 4 });
    // the screenshot arrives as base64 and is stored inline — there is no file for it
    const screenshotUrl = capture.screenshot ? `data:image/png;base64,${capture.screenshot}` : null;
    const logoUrl = capture.logoCandidates[0] ?? capture.ogImage ?? null;
    const faviconUrl = capture.faviconHref ?? null;

    const designMd = renderDesignMd({
      name,
      property,
      oneLiner: authored.oneLiner,
      voice: authored.voice,
      colors,
      fonts: capture.fonts,
      tokens: capture.tokens,
      companyContext: authored.companyContext,
      visualMood: authored.visualMood,
      iconography: authored.iconography,
      bannedSample: authored.bannedWords,
      source: capture.extraction.source,
    });

    await saveBrain({
      property,
      name,
      oneLiner: authored.oneLiner,
      voice: authored.voice,
      colors,
      fonts: capture.fonts,
      tokens: capture.tokens,
      extraction: capture.extraction,
      bannedWords: authored.bannedWords,
      logoUrl,
      faviconUrl,
      screenshotUrl,
      designMd,
    });

    onProgress?.({ phase: "Complete", done: 4, total: 4 });
    return {
      property,
      name,
      source: capture.extraction.source,
      colors: colors.brand.length + colors.neutrals.length + colors.semantic.length,
      fonts: capture.fonts.families.length,
      banned: authored.bannedWords.length,
      hasScreenshot: !!screenshotUrl,
      tookMs: Date.now() - startedAt,
    };
  } catch (err) {
    await markError(property, (err as Error).message);
    throw err;
  }
}
