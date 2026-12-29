/**
 * The blocked-word list actually in force for one brand.
 *
 * = the auto-detected robotic words + the user's own additions, minus anything they
 * explicitly allow-listed. De-duplication is case-insensitive but the ORIGINAL casing
 * of the first occurrence is kept, because the list is shown to the user and shipped
 * verbatim in the export's banned-words.txt.
 *
 * Pure function — client-safe.
 */

import type { BrandBrain } from "./types";

export function effectiveBannedWords(
  brain: Pick<BrandBrain, "bannedWords" | "customWords" | "allowedWords">,
): string[] {
  const allowed = new Set(brain.allowedWords.map((w) => w.toLowerCase()));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...brain.bannedWords, ...brain.customWords]) {
    const key = raw.toLowerCase().trim();
    if (!key || allowed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(raw.trim());
  }
  return out;
}
