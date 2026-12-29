// lib/gsc/resolve as it used to be: a site the account doesn't have, or none at all, is the first
// site. `OLD_FALLBACK=1 node app/api/brand/__tests__/run.mjs routes` runs the routes with this, and
// lib/gsc/__tests__/sites does the same for every other route.
import { listProperties } from "@/lib/gsc/service";
import { namesProperty } from "../../../../../lib/gsc/resolve";

export { namesProperty };
async function old(requested: unknown): Promise<string | null> {
  const { properties } = await listProperties();
  if (!properties.length) return null;
  return typeof requested === "string" && properties.some((p) => p.siteUrl === requested) ? requested : properties[0].siteUrl;
}
export const resolveProperty = old;
export const exactProperty = old;
