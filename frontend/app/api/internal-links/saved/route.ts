import { type NextRequest, NextResponse } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteToRead } from "@/lib/gsc/requestSite";
import { getAnalysis, getLatestAnalysis } from "@/lib/internal-links/store";
import { fromSaved } from "../_lib/saved";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * GET /api/internal-links/saved → { map }
 *   ?id=…        one specific past run
 *   ?property=…  that property's most recent run (what the page restores on load)
 *
 * 200 with `map: null` when there's nothing stored, for a property or an id: "no saved run" is a
 * normal state, and the page shows the demo map for a property that was never crawled.
 *
 * So anything else must never look like that. These are errors, also with `map: null`:
 *   - a property the account doesn't have (lib/gsc/requestSite), even when the database is down
 *   - 400 bad_id: not the form of a run's id. Postgres would refuse to compare it, which would
 *     look like a broken database, and trying again wouldn't help
 *   - 503 saved_unavailable: the saved runs couldn't be read (../_lib/saved)
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    if (UUID.test(id)) return fromSaved("map", () => getAnalysis(id));
    return NextResponse.json({ map: null, error: "bad_id", message: "That isn't a saved crawl." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const requested = req.nextUrl.searchParams.get("property");
  if (!namesProperty(requested)) return NextResponse.json({ map: null });
  const { property, refusal } = await siteToRead(requested);
  if (refusal) return refuse(refusal, { map: null });
  return fromSaved("map", () => getLatestAnalysis(property));
}
