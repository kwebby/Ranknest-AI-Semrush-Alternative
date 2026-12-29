/**
 * GET /api/local/website?business=<id>[&force=1]: the business's own website, from the user's Search
 * Console and Analytics (free, read-only, no new Google scopes). Computed from the business's property:
 *
 *   gsc  the local searches its site shows for (its town, "near me", its categories …) in the app's last
 *        28 days, with the 28 before (lib/local/website localQueries)
 *   ga   visits from Google Maps and the business profile by week, with key events, and visits that
 *        started on contact, booking and "find us" pages (lib/local/website isMapsVisit, contactKindOf)
 *
 * Each half answers `{ ok: false, reason, message }` on its own when it can't be read (Google not
 * connected, no Analytics scope, no GA4 property for the site …), so one missing never hides the other.
 * `force=1` reads Analytics again instead of the copy kept for a day.
 */
import { NextResponse } from "next/server";
import { getBusiness } from "@/lib/local/store";
import { readWebsite } from "./google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const id = params.get("business") ?? "";
  if (!id) return NextResponse.json({ error: "business is required" }, { status: 400 });
  const business = await getBusiness(id);
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(await readWebsite(business, { force: params.get("force") === "1" }), { headers: { "Cache-Control": "no-store" } });
}
