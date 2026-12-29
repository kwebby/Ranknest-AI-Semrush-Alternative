/**
 * The Brain the user is working in right now, as seen from the server.
 *
 * The selected property lives in the browser (PropertyProvider); it reaches the server in one
 * of two ways, in this order of trust:
 *
 *   1. explicitly — a route that already takes `property` (GSC, KB, AI chat, X Master's
 *      `x:@handle`) passes it in, and that always wins;
 *   2. the `rn_property` cookie PropertyProvider keeps in step with the selection, which every
 *      same-origin request carries — so keyword research, SERP checks and searches, which
 *      never send a property, still land in the right Brain.
 *
 * Neither falls back to the first connected property the way lib/gsc/resolve does: guessing
 * would file one site's work in another site's Brain, which is worse than filing it under
 * General.
 *
 * Only callable inside a request (route handler, server action). Background jobs that save
 * after the request has ended must capture the scope when they start and pass it along.
 *
 * Server-only.
 */

import { cookies } from "next/headers";
import { GENERAL_SCOPE, PROPERTY_COOKIE, brainScopeOf } from "./scope";

/** The raw selected property from the request cookie, or null outside a request / when unset. */
export async function selectedPropertyFromCookie(): Promise<string | null> {
  try {
    const value = (await cookies()).get(PROPERTY_COOKIE)?.value;
    if (!value) return null;
    // Next hands cookie values over already decoded. Decoding again turned a property whose URL
    // holds an escape ("…/caf%C3%A9/") into a different string — and a different Brain — than
    // the one routes receive explicitly. Decode only a value that still looks encoded.
    let decoded = value.trim();
    if (!decoded.includes(":") && /%3A/i.test(decoded)) {
      try {
        decoded = decodeURIComponent(decoded).trim();
      } catch {
        return null;
      }
    }
    // A cookie is client-controlled: bound it before it goes anywhere near a query.
    return decoded && decoded.length <= 300 ? decoded : null;
  } catch {
    // Not inside a request (a background job) — the caller should have captured it.
    return null;
  }
}

/** The Brain scope for this request: explicit property first, then the cookie, else General. */
export async function activeScope(explicit?: string | null): Promise<string> {
  if (explicit && explicit.trim()) return brainScopeOf(explicit);
  const selected = await selectedPropertyFromCookie();
  return selected ? brainScopeOf(selected) : GENERAL_SCOPE;
}
