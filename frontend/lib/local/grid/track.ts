/**
 * "Always add to tracking": every keyword a user scans or checks joins the business's tracked
 * keywords (`keywords`), so Tracking and "Update all" cover it from then on. Server-only (track);
 * withTracked is pure.
 */

import { updateBusiness } from "../store";
import type { LocalBusiness } from "../types";

/** The business keeps at most this many tracked keywords (the PATCH route's limit). */
export const MAX_TRACKED = 50;

/** The tracked list with `more` added: kept in order, each once (whatever its case), at most MAX_TRACKED. */
export function withTracked(existing: readonly string[], more: readonly string[]): string[] {
  const out = [...existing];
  const seen = new Set(existing.map((k) => k.trim().toLowerCase()));
  for (const raw of more) {
    const k = raw.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!k || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out.slice(0, MAX_TRACKED);
}

/** Adds the keywords to the business's tracked ones (nothing is written when they're all there). */
export async function track(business: LocalBusiness, keywords: readonly string[]): Promise<void> {
  const next = withTracked(business.keywords, keywords);
  if (next.length === business.keywords.length) return;
  await updateBusiness(business.id, { keywords: next });
}
