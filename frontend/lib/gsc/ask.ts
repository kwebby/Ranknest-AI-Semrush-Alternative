/**
 * Asks one of the app's routes about a site, for the pages that show its data. What went wrong comes
 * back as words to show. So a refusal, an error page or no answer never counts as an empty answer, or
 * as one that worked.
 *
 * A refused site is explained in the route's own words (./refusal). Any other error's `message` can be
 * a service's raw text, so the page's own words are used instead.
 *
 * Pure: client-safe.
 */

import { siteRefusal } from "./refusal";

export interface Problem {
  text: string;
  /** The route's `error`, when it sent one. For choosing what to say, never to show. */
  code: string | null;
  /** Whether asking again could work. It can't while the account doesn't have the site. */
  again: boolean;
}

export type Answer<T> = { data: T; problem?: undefined } | { data?: undefined; problem: Problem };

export const NO_ANSWER = "The app didn't answer. Check that it's still running, then try again.";

/** Asking again gets the same answer for these. */
const FINAL = new Set(["no_property", "unknown_property", "site_mismatch"]);

/** What's wrong, from a route's JSON. `otherwise` is for anything but a refused site. */
export function problemFrom(json: unknown, otherwise: string): Problem {
  const { error } = (json && typeof json === "object" ? json : {}) as { error?: unknown };
  const code = typeof error === "string" && error ? error : null;
  return { text: siteRefusal(json) ?? otherwise, code, again: !code || !FINAL.has(code) };
}

/**
 * `otherwise` is what to say when the route doesn't explain, or its answer can't be read. `valid` checks
 * that an answer has what the page needs: one that doesn't is a problem too.
 */
export async function askRoute<T extends object>(
  url: string,
  otherwise: string,
  { valid, ...init }: RequestInit & { valid?: (json: T) => boolean } = {},
): Promise<Answer<T>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { problem: { text: NO_ANSWER, code: null, again: true } };
  }
  const json = (await res.json().catch(() => null)) as T | null;
  if (res.ok && json && typeof json === "object" && !Array.isArray(json) && (!valid || valid(json))) return { data: json };
  return { problem: problemFrom(json, otherwise) };
}

export const postJson = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
