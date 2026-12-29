/**
 * Which of the account's sites a request is for. A site that's named is used only if the account has
 * it, spelled exactly the same. No other site is ever used in its place. These used to pick the first
 * site instead, so a request naming a disconnected site read, changed or spent for another one.
 *
 *   exactProperty     anything that changes, files, spends or sends data to an AI. It has to be named.
 *   resolveProperty   reads only. With no site named (a cold load), the account's first one.
 *
 * null means there's no such site. Never treat it as "no filter", or as every site. Routes use
 * lib/gsc/requestSite, which also says why.
 *
 * All of them throw when the account's sites can't be checked: the sign-in has ended, or Google can't be
 * reached and there's no saved list. Offline with a saved list, they use that (listProperties).
 *
 * Server-only.
 */

import { listProperties } from "@/lib/gsc/service";

/** The account's sites. Throws when they can't be checked, so an empty list really means there are none. */
export async function accountSites(): Promise<Awaited<ReturnType<typeof listProperties>>["properties"]> {
  const { properties, unchecked } = await listProperties();
  if (unchecked) throw new Error("Google couldn't be asked for the account's sites, and none are saved");
  return properties;
}

/**
 * Whether a request names a site at all. A missing, null or blank value doesn't. Anything else does,
 * even if it can't be a site (a number, a list …), so it's refused and never counts as "no site".
 */
export function namesProperty(requested: unknown): boolean {
  if (requested === undefined || requested === null) return false;
  return typeof requested !== "string" || requested.trim() !== "";
}

/** The site named, if the account has it. null when none is named, or it's one the account doesn't have. */
export async function exactProperty(requested: unknown): Promise<string | null> {
  if (typeof requested !== "string" || !namesProperty(requested)) return null;
  const properties = await accountSites();
  return properties.find((p) => p.siteUrl === requested)?.siteUrl ?? null;
}

/** For reads: the site named, if the account has it. Only with none named, the account's first one. */
export async function resolveProperty(requested: unknown): Promise<string | null> {
  if (namesProperty(requested)) return exactProperty(requested);
  const properties = await accountSites();
  return properties[0]?.siteUrl ?? null;
}
