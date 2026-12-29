/**
 * A route's own words for why it refused a site (lib/gsc/requestSite) or couldn't read what's saved for
 * it (app/api/internal-links/_lib/saved), or null for any other answer. Only these are written for the
 * user: another error's `message` can be a service's raw text.
 *
 * Pure: client-safe.
 */
const REFUSALS = new Set(["no_property", "unknown_property", "sites_unavailable", "site_mismatch", "saved_unavailable", "bad_id"]);

export function siteRefusal(json: unknown): string | null {
  const { error, message } = (json && typeof json === "object" ? json : {}) as { error?: unknown; message?: unknown };
  return typeof error === "string" && REFUSALS.has(error) && typeof message === "string" && /\S\s+\S/.test(message) ? message : null;
}
