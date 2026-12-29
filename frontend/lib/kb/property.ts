/**
 * Which knowledge base a /api/kb route acts on.
 *
 * kb_pages holds more than site indexes: X Master profiles index under "x:@handle" and each
 * Brain under "brain" / "brain:<scope>". Anything that is not a Search Console property used to
 * become the first connected site, so an X profile's card on the Knowledge Base page deleted,
 * synced and searched the first site's index instead.
 *
 * A request that names something gets exactly that: a connected property, or an index that
 * already exists (a site synced and later disconnected, which the page promises can be
 * cleared) — or nothing. Never a Brain or an X profile, and never the first site in its place:
 * a card whose index was just cleared must show empty, not another site's numbers. A request that
 * names nothing gets nothing, too. Only GET /api/kb, a read, uses the first property then.
 *
 * An index that already exists can be read, searched and cleared by its exact name, even when the
 * account's sites can't be checked. A sync crawls a site and can spend, so POST /api/kb/sync takes
 * only a connected one (lib/gsc/requestSite).
 *
 * Server-only.
 */

import { isBrainKbNamespace } from "@/lib/brain/scope";
import { siteFrom, type SiteFor } from "@/lib/gsc/requestSite";
import { accountSites } from "@/lib/gsc/resolve";
import { listKbProperties } from "./store";

/** A namespace that is not a website's knowledge base. */
export const isNotSiteKb = (property: string): boolean =>
  isBrainKbNamespace(property) || property.startsWith("x:@");

export async function kbPropertyFor(requested: unknown): Promise<string | null> {
  const name = typeof requested === "string" ? requested.trim() : "";
  if (!name || isNotSiteKb(name)) return null;
  const indexed = await listKbProperties().catch(() => []);
  if (indexed.some((p) => p.property === name)) return name;
  return (await accountSites()).some((p) => p.siteUrl === name) ? name : null;
}

/** The index a route was asked for, or the answer that refuses it. */
export const kbToUse = (requested: unknown): Promise<SiteFor<string>> => siteFrom(kbPropertyFor, requested);
