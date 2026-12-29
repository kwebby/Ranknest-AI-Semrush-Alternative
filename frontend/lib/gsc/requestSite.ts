/**
 * The site a request is for, or the answer that refuses it. Every route that takes a Search Console
 * site uses this, so none reads, changes, files or spends for another site (lib/gsc/resolve).
 *
 *   400 no_property        no site was named (or, for a read, the account has none)
 *   404 unknown_property   the account doesn't have the site that was named
 *   503 sites_unavailable  the account's sites couldn't be checked, so nothing was done
 *
 *   siteToChange   changes, files, spends or sends data to an AI: a site has to be named
 *   siteToRead     reads: with no site named, the account's first one
 *   siteOrNone     tools that also work without a site (AI Flow, carousels): with none named, none
 *
 * Use what these return, never the site in the request. A route whose page reads errors in its own
 * format uses `refusal` to build one that means the same.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { exactProperty, namesProperty, resolveProperty } from "@/lib/gsc/resolve";

export interface SiteRefusal {
  error: "no_property" | "unknown_property" | "sites_unavailable";
  message: string;
  status: 400 | 404 | 503;
}

export type SiteFor<T extends string | null> =
  | { property: T; refused?: undefined; refusal?: undefined }
  | { property?: undefined; refused: NextResponse; refusal: SiteRefusal };

const REFUSALS = {
  no_property: { error: "no_property", message: "No site was named.", status: 400 },
  unknown_property: { error: "unknown_property", message: "This Google account doesn't have that site. Nothing was read or changed.", status: 404 },
  sites_unavailable: {
    error: "sites_unavailable",
    message: "RanknestAI couldn't check which sites your Google account has, so nothing was read or changed. Try again, or reconnect Google under Properties.",
    status: 503,
  },
} as const satisfies Record<SiteRefusal["error"], SiteRefusal>;

/** A refusal as the usual JSON answer. `more` adds what the page reads from a normal answer, such as an empty list. */
export const refuse = (refusal: SiteRefusal, more: Record<string, unknown> = {}): NextResponse =>
  NextResponse.json({ ...more, error: refusal.error, message: refusal.message }, { status: refusal.status, headers: { "Cache-Control": "no-store" } });

/** A refusal for code whose errors are answered in one place: that place answers it with `refuse`. */
export class SiteRefused extends Error {
  constructor(readonly refusal: SiteRefusal) {
    super(refusal.error);
    this.name = "SiteRefused";
  }
}

const refusedWith = (error: SiteRefusal["error"]) => ({ refusal: REFUSALS[error], refused: refuse(REFUSALS[error]) });

/** What `how` finds for a request, or why there's none. `how` must never pick a site the request doesn't name, except for a read. */
export async function siteFrom(how: (requested: unknown) => Promise<string | null>, requested: unknown): Promise<SiteFor<string>> {
  let property: string | null;
  try {
    property = await how(requested);
  } catch (err) {
    console.error("[gsc] couldn't check the account's sites:", String((err as Error)?.message ?? err).slice(0, 200));
    return refusedWith("sites_unavailable");
  }
  if (property) return { property };
  return refusedWith(namesProperty(requested) ? "unknown_property" : "no_property");
}

export const siteToChange = (requested: unknown): Promise<SiteFor<string>> => siteFrom(exactProperty, requested);

export const siteToRead = (requested: unknown): Promise<SiteFor<string>> => siteFrom(resolveProperty, requested);

export const siteOrNone = async (requested: unknown): Promise<SiteFor<string | null>> => (namesProperty(requested) ? siteFrom(exactProperty, requested) : { property: null });
