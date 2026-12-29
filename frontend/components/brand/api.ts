/**
 * Asks Brand Voice's routes (/api/brand), and puts what went wrong in the user's words.
 *
 * A route that's asked for a site the account doesn't have refuses. It never uses another site
 * (app/api/brand/site.ts). An answer that names another site counts as a refusal here too.
 */

import { noteSiteError } from "@/lib/siteData";
import { isFor } from "./util";

/**
 *   gone       the account doesn't have this site any more
 *   unchecked  the account's sites couldn't be checked
 *   failed     anything else
 */
export type Problem = "gone" | "unchecked" | "failed";

export type Answer<T> = { data: T; problem?: undefined } | { data?: undefined; problem: Problem };

async function problemIn(res: Response): Promise<Problem> {
  const { error } = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown };
  return error === "unknown_property" ? "gone" : error === "sites_unavailable" ? "unchecked" : "failed";
}

export async function askBrand<T extends object>(property: string, url: string, init?: RequestInit): Promise<Answer<T>> {
  try {
    const res = await fetch(url, init);
    if (!res.ok) {
      const problem = await problemIn(res);
      // A site the account doesn't have makes the picker look again (lib/siteData).
      if (problem === "gone") noteSiteError("unknown_property", property);
      return { problem };
    }
    const data = (await res.json()) as T & { property?: string };
    return data.property === undefined || isFor(property, data.property) ? { data } : { problem: "gone" };
  } catch {
    return { problem: "failed" };
  }
}

export const postJson = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const UNCHECKED = "RanknestAI couldn't check which sites your Google account has";

/** Why something the user tried didn't happen. `undone` finishes "so nothing was …". */
export function explain(problem: Problem, site: string, undone: string): string {
  if (problem === "gone") return `${site} isn't connected any more, so nothing was ${undone}.`;
  if (problem === "unchecked") return `${UNCHECKED}, so nothing was ${undone}. Try again, or reconnect Google under Properties.`;
  return "That didn't work. Try again.";
}

/** Why something didn't load. */
export const explainLoad = (problem: Problem): string =>
  problem === "gone"
    ? "Anything saved for its brand voice is still here. Connect the site again under Properties to see it or change it."
    : problem === "unchecked"
      ? `${UNCHECKED}. Try again, or reconnect Google under Properties.`
      : "Nothing was changed. Try again.";

/** Saves the brand voice's .zip, or says why not. A plain link would replace the app with the error. */
export async function downloadBrand(property: string): Promise<Problem | null> {
  try {
    const res = await fetch(`/api/brand/download?property=${encodeURIComponent(property)}`, { cache: "no-store" });
    if (!res.ok) return await problemIn(res);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "brand-voice.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Not straight away: that can cancel the download in some Chromium builds.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return null;
  } catch {
    return "failed";
  }
}
