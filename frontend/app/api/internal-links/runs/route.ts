import { type NextRequest, NextResponse } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteToRead } from "@/lib/gsc/requestSite";
import { listRuns } from "@/lib/internal-links/store";
import { fromSaved } from "../_lib/saved";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/internal-links/runs[?property=…] → { runs }
 *
 * With a property: that property's history. Without: the newest run of every property,
 * which is what the page shows before a property is picked. A property the account doesn't
 * have is refused (lib/gsc/requestSite), and never becomes "without", even when the database
 * is down.
 *
 * When the saved runs can't be read it's 503 saved_unavailable with an empty list
 * (../_lib/saved). An empty list alone would say nothing was ever crawled, and the page would
 * ask for a first crawl. History is still optional: the tool works without it, so the page
 * shows the error beside a crawl it can still start.
 */
export async function GET(req: NextRequest) {
  const requested = req.nextUrl.searchParams.get("property");
  let property: string | undefined;
  if (namesProperty(requested)) {
    const site = await siteToRead(requested);
    if (site.refusal) return refuse(site.refusal, { runs: [] });
    property = site.property;
  }
  return fromSaved("runs", () => listRuns(property));
}
