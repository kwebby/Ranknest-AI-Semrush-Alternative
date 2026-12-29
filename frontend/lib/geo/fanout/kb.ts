/**
 * Which Knowledge Base Query Fan-Out searches for a site, when none was built under the exact property.
 *
 * Search Console lists one website as several properties: `sc-domain:kelmio.example`, `https://kelmio.example/`,
 * `https://www.kelmio.example/`, `http://kelmio.example/`. They share one Brain (lib/brain/scope), so a site's
 * fan-out queries show under every one of them. A Knowledge Base, though, is kept under the exact property
 * it was built for. Built while `https://kelmio.example/` was selected, it had no pages for `sc-domain:kelmio.example`,
 * and Opportunities said "Your Knowledge Base has no pages for this site yet" beside 151 queries.
 *
 * So the same website's Knowledge Base is used, from any form of its property: the same host once
 * `sc-domain:`, the scheme, `www.` and the trailing slash are left out. That's the property's Brain
 * (brainScopeOf), so the coverage saved from it is the Brain's own and shows (store isOwnCoverage). Best
 * first: the exact property, then the one synced most recently, then the one with the most pages.
 *
 * Never another website's (a subdomain such as shop.kelmio.example is another website), never a sub-folder
 * property's (https://kelmio.example/blog/ is its own Brain, and only part of the site), and never a Brain's
 * summaries (`brain`, `brain:*`) or an X profile's posts (`x:@*`), which share the same table.
 *
 * Pure: no database or network, so it's tested on its own (__tests__/kbmatch.test.ts).
 */

import { brainScopeOf, isBrainKbNamespace, scopeHost } from "@/lib/brain/scope";

/** A Knowledge Base that has pages, as lib/kb/store listKbProperties lists it. */
export interface KbBase {
  property: string;
  pages: number;
  lastSync: string | null;
}

/** A namespace that is not a website's Knowledge Base (the same rule as lib/kb/property isNotSiteKb). */
export const notSiteKb = (name: string): boolean => isBrainKbNamespace(name) || name.startsWith("x:@");

/** The website a property is about: its host without `www.`, or null for anything that isn't a website. */
export function siteHostOf(property: string | null | undefined): string | null {
  const name = String(property ?? "").trim();
  if (!name || notSiteKb(name)) return null;
  return scopeHost(brainScopeOf(name));
}

/** How close a Knowledge Base is to the selected property: 0 is the property itself, 1 another form of it, null is another website (or not one). */
export function kbCloseness(selected: string, base: string): number | null {
  if (notSiteKb(base) || notSiteKb(selected)) return null;
  if (base === selected) return 0;
  const host = siteHostOf(selected);
  if (!host || siteHostOf(base) !== host) return null;
  return brainScopeOf(base) === brainScopeOf(selected) ? 1 : null;
}

const time = (iso: string | null): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** The best Knowledge Base of the selected property's own website, or null when it has none with pages. */
export function sameSiteKb<T extends KbBase>(selected: string | null | undefined, bases: readonly T[]): T | null {
  const name = String(selected ?? "").trim();
  if (!name) return null;
  let best: { base: T; rank: number } | null = null;
  for (const base of bases) {
    if (!base || typeof base.property !== "string" || !(base.pages > 0)) continue;
    const rank = kbCloseness(name, base.property);
    if (rank === null) continue;
    const better =
      !best ||
      rank < best.rank ||
      (rank === best.rank && (time(base.lastSync) > time(best.base.lastSync) || (time(base.lastSync) === time(best.base.lastSync) && base.pages > best.base.pages)));
    if (better) best = { base, rank };
  }
  return best?.base ?? null;
}
