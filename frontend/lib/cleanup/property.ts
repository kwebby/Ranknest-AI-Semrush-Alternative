/**
 * The property filter for cleanup: the header picker's selection, or every property.
 *
 * There is ONE property picker in the app (the header). Cleanup never grows its own: "current"
 * means whatever the `rn_property` cookie says, captured when the request arrives — a cleanup
 * job outlives its request, so it carries the value with it instead of reading the cookie later.
 *
 * Tables spell a property in different ways, and "current" follows the way each one does:
 *  - flows, carousels, thumbnails, planner items, knowledge bases and the Search Console cache
 *    keep the raw header siteUrl, and their own pages list them by exactly that value
 *    (`property = $1`). So does cleanup (rawMatches): with both `sc-domain:example.com` and
 *    `https://www.example.com/` in the picker, "current" is only the one picked, as on the tool
 *    pages — never the twin that shares its Brain.
 *  - history and brain_nodes keep the canonical Brain scope, where those twins ARE one Brain
 *    (lib/brain/scope), so they compare scopes (scopeMatches).
 *  - X Master keeps "x:@handle", which the header never holds: "current" matches none of it.
 * Rows written before per-property Brains existed have no scope at all; they belong to no
 * property and only "all" reaches them.
 *
 * Server-only (reads the request cookie).
 */

import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { GENERAL_SCOPE, brainScopeOf, scopeLabel } from "@/lib/brain/scope";

export interface CurrentProperty {
  /** The raw siteUrl from the cookie, or null when nothing is selected. */
  siteUrl: string | null;
  /** Its Brain scope; "" (General) when nothing is selected. */
  scope: string;
  label: string;
}

export function currentPropertyOf(siteUrl: string | null): CurrentProperty {
  const scope = siteUrl ? brainScopeOf(siteUrl) : GENERAL_SCOPE;
  return { siteUrl, scope, label: siteUrl ? propertyLabel(siteUrl) : "no property selected (General)" };
}

/** Call inside the request: the header picker's selection at the moment the user pressed the button. */
export async function currentPropertyFromRequest(): Promise<CurrentProperty> {
  return currentPropertyOf(await selectedPropertyFromCookie());
}

export type PropertyScope = { all: true } | { all: false; current: CurrentProperty };

/**
 * A raw property value as stored by the tool (the header siteUrl, "x:@handle", null) belongs to
 * the current property: exactly the siteUrl picked, or — with nothing picked — no property.
 */
export function rawMatches(raw: string | null | undefined, scope: PropertyScope): boolean {
  if (scope.all) return true;
  const value = (raw ?? "").trim();
  const current = scope.current.siteUrl?.trim() ?? "";
  return value === current;
}

/**
 * A stored canonical scope (history.scope, brain_nodes.scope) belongs to the current property.
 * NULL = saved before scopes existed: not tied to any property, so never "current".
 */
export function scopeMatches(stored: string | null | undefined, scope: PropertyScope): boolean {
  if (scope.all) return true;
  if (stored === null || stored === undefined) return false;
  return stored === scope.current.scope;
}

/**
 * How a raw property is named in a preview, keeping twins apart: "example.com (domain)" for
 * `sc-domain:example.com`, "www.example.com" for `https://www.example.com/`, "http://example.com"
 * for an http:// prefix. Two rows under the same Brain must never read the same.
 */
export function propertyLabel(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "General";
  if (/^x:@/i.test(value)) return scopeLabel(brainScopeOf(value));
  if (/^sc-domain:/i.test(value)) return `${value.replace(/^sc-domain:/i, "")} (domain)`;
  return value.replace(/^https:\/\//i, "").replace(/\/+$/, "") || value;
}
