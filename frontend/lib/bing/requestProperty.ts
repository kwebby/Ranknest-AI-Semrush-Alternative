/**
 * The Search Console property a Bing status check is about. Unlike a data read, a status check also
 * works with none named (Settings → API keys tests the key before any site is connected), so a
 * missing property is null, never the account's first one. A named one must be the account's
 * (lib/gsc/requestSite), or the route refuses it.
 *
 * Server-only.
 */

import type { NextResponse } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { siteToRead } from "@/lib/gsc/requestSite";

export async function statusProperty(requested: unknown): Promise<{ property: string | null; refused?: undefined } | { property?: undefined; refused: NextResponse }> {
  if (!namesProperty(requested)) return { property: null };
  const { property, refused } = await siteToRead(requested);
  return refused ? { refused } : { property };
}
