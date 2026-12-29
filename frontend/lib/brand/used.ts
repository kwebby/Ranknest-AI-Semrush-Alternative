/**
 * Whose Brand Voice an AI result was written with. It's kept in the result's History row (`meta`),
 * because a result made in one property's brand must never answer for another. The row's Brain isn't
 * enough: one website's properties share a Brain, but each has its own Brand Voice.
 *
 *   "sc-domain:…"   written with that exact property's
 *   null            written with none
 *   undefined       not recorded. Those rows are older, and may hold the wrong brand: with no property
 *                   named, the prompt used to take the only ready one or the first property's
 *
 * Pure: client-safe.
 */

export type BrandUsed = string | null | undefined;

/** For a History row's `meta`. */
export const brandMeta = (site: string | null): { brandSite: string | null } => ({ brandSite: site });

/** What a History row's `meta` says. */
export function brandUsed(meta: Record<string, unknown> | null | undefined): BrandUsed {
  const site = meta?.brandSite;
  return site === null || (typeof site === "string" && site) ? site : undefined;
}

/** Whether a result written with `used` can answer for `site` (null: no property, so no brand). */
export const canReuse = (used: BrandUsed, site: string | null): boolean => used === null || (used !== undefined && used === site);
