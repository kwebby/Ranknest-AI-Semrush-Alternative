/**
 * The browser's half of lib/gsc/resolve: one site's data is only ever shown under that site's name,
 * and when the server refuses the selected site, the sidebar's picker reads its list again.
 * Pure functions and one event. Client-safe.
 *
 * Why a site was refused is said in the route's own words (lib/gsc/refusal).
 */

/** Something loaded for a site, kept with that site. */
export interface SiteData<T> {
  site: string;
  value: T;
}

/** What was loaded for `site`, or null when what is held is another site's. */
export const dataFor = <T>(held: SiteData<T> | null, site: string | null | undefined): T | null =>
  held && site && held.site === site ? held.value : null;

/** "kelmio.example" from any way a property is spelled. */
export const siteName = (site: string): string =>
  site.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The site the picker should have selected. `lost` is the one the user had, when the account no
 * longer has it: the picker moves to the first site, and says so (components/layout/LostSiteNotice).
 * `known` is false while Google isn't connected at all, or its sites couldn't be checked: nothing is
 * "lost" then.
 */
export function pickSite(
  sites: readonly { siteUrl: string }[],
  wanted: string | null,
  known: boolean,
): { site: string | null; lost: string | null } {
  if (wanted && sites.some((s) => s.siteUrl === wanted)) return { site: wanted, lost: null };
  return { site: sites[0]?.siteUrl ?? null, lost: known ? wanted || null : null };
}

/** Sent when a route refused a site the account doesn't have; `detail` is that site. */
export const SITE_REFUSED_EVENT = "rn:site-refused";

/** Call with a route's `error` after asking about `site`. Anything but a refused site is ignored. */
export function noteSiteError(error: unknown, site: string | null | undefined): void {
  if (error !== "unknown_property" || !site || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(SITE_REFUSED_EVENT, { detail: site }));
}
