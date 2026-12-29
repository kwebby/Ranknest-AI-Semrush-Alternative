/**
 * Which Brain a piece of activity belongs to.
 *
 * Every connected property has its OWN Brain: keyword research done while kelmio.example was the
 * selected property is kelmio.example's memory, and a chat about harborlane.example never sees it.
 * A Brain is identified by a SCOPE — one short canonical string per site, worked out here and
 * nowhere else:
 *
 *   sc-domain:kelmio.example, https://kelmio.example/, https://www.kelmio.example/,
 *   http://kelmio.example/, "kelmio.example (http)" (a display name)        → "kelmio.example"
 *   https://kelmio.example/blog/  (a sub-folder property)               → "kelmio.example/blog"
 *   x:@Handle  (an X Master profile)                                → "x:@handle"
 *   android-app://com.example and other shapes                      → folded verbatim
 *   nothing selected, not connected, demo                           → ""  (the General Brain)
 *
 * The domain and root URL-prefix variants of one site share a Brain on purpose: they are the
 * same website, and every site-centric tool (GA4, audits, backlinks) already treats them as
 * one. A sub-folder is a separate section of the site, so it gets its own.
 *
 * Node ids carry the scope, so the same keyword in two Brains is two nodes with their own hits,
 * edges and history — nothing is shared between Brains, not even an entity hub:
 *
 *   General:      term:ai seo                (identical to ids written before scopes existed)
 *   kelmio.example:   kelmio.example::term:ai seo
 *
 * Pure functions only — safe on client and server.
 */

import type { BrainNodeKind } from "./types";

/** The Brain for activity that happened with no property selected. */
export const GENERAL_SCOPE = "";

/**
 * The cookie PropertyProvider mirrors the selected property into (the raw siteUrl), so routes
 * that never receive a property — keyword research, SERP checks, searches — still know which
 * Brain the user was working in.
 */
export const PROPERTY_COOKIE = "rn_property";

const MAX_SCOPE = 200;

/** Lower-case host without `www.` — the same folding normalize.hostOf applies. */
const hostPart = (raw: string): string | null => {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!host.includes(".") || !/^[a-z0-9.-]+$/.test(host) || /^[\d.]+$/.test(host)) return null;
  return host;
};

/** The canonical Brain scope for any way the app spells a property. "" = General. */
export const brainScopeOf = (raw: unknown): string => {
  if (typeof raw !== "string") return GENERAL_SCOPE;
  const text = raw.trim();
  if (!text) return GENERAL_SCOPE;

  // X Master profiles are their own Brains.
  if (/^x:@/i.test(text)) {
    const handle = text.slice(3).trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
    return handle ? `x:@${handle}` : GENERAL_SCOPE;
  }
  if (/^sc-domain:/i.test(text)) {
    return hostPart(text.replace(/^sc-domain:/i, "")) ?? text.toLowerCase().slice(0, MAX_SCOPE);
  }
  // A display name for an http:// twin: "kelmio.example (http)".
  const label = text.replace(/\s*\((?:https?)\)\s*$/i, "");
  if (/^https?:\/\//i.test(label)) {
    const host = hostPart(label);
    if (!host) return text.toLowerCase().slice(0, MAX_SCOPE);
    let path = "";
    try {
      path = new URL(label).pathname.replace(/\/+$/, "").toLowerCase();
    } catch {
      path = "";
    }
    return `${host}${path}`.slice(0, MAX_SCOPE);
  }
  // A bare host or display name: "kelmio.example", "www.kelmio.example".
  if (!/[\s/]/.test(label)) {
    const host = hostPart(label);
    if (host) return host;
  }
  // android-app://…, platform properties and anything else: folded, kept verbatim.
  return text.toLowerCase().slice(0, MAX_SCOPE);
};

/** The website a scope is about, when it is one — "kelmio.example/blog" → "kelmio.example". */
export const scopeHost = (scope: string): string | null => {
  if (!scope || scope.startsWith("x:@")) return null;
  return hostPart(scope.split("/")[0] ?? "");
};

/** How a scope is named to the user. */
export const scopeLabel = (scope: string): string => {
  if (!scope) return "General";
  if (scope.startsWith("x:@")) return `@${scope.slice(3)} on X`;
  return scope;
};

/**
 * A node id inside a Brain. The General Brain keeps the plain `kind:key` form, which is also
 * what every node looked like before Brains were split — so General needs no migration.
 */
export const scopedId = (scope: string, kind: BrainNodeKind, key: string): string =>
  scope ? `${scope}::${kind}:${key}` : `${kind}:${key}`;

/** The KB namespace a Brain's summaries are indexed under, so semantic recall is scoped at the source. */
export const brainKbNamespace = (scope: string): string => (scope ? `brain:${scope}` : "brain");

/** True for any KB namespace that belongs to a Brain rather than a website or an X profile. */
export const isBrainKbNamespace = (namespace: string): boolean =>
  namespace === "brain" || namespace.startsWith("brain:");
