/**
 * GET /api/local/properties/hints?property=<siteUrl>: what the app already knows about a site's business,
 * to start a Google Maps search with: brand names (Brand Voice, the Knowledge Base's home page, the site's
 * branded searches) and towns (addresses on its pages). Free: nothing is bought, no AI is asked, and only
 * a site the account has is read.
 */
import { NextResponse } from "next/server";
import { refuse, siteToChange } from "@/lib/gsc/requestSite";
import { readHints } from "../../website/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // A site has to be named, and be one the account has (never the first one in its place).
  const { property, refusal } = await siteToChange(new URL(req.url).searchParams.get("property"));
  if (refusal) return refuse(refusal);
  return NextResponse.json(await readHints(property), { headers: { "Cache-Control": "no-store" } });
}
