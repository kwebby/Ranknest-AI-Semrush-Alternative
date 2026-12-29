/**
 * The `?scope=` parameter every Brain API route takes: which Brain to read or change.
 * Absent means General. It is canonicalised (brainScopeOf is idempotent on a scope and also
 * accepts a raw siteUrl), so a caller cannot address a Brain by an alias the store never uses.
 *
 * Server-only (route handlers).
 */

import { brainScopeOf } from "./scope";

export const readScope = (params: URLSearchParams): string => brainScopeOf((params.get("scope") ?? "").slice(0, 300));
