/**
 * GET /api/brand/download?property=… → the Brand Voice profile as a .zip attachment
 * (design.md, colors_and_type.css, _ds_manifest.json, banned-words.txt, preview pages
 * and the logo/favicon/screenshot assets).
 *
 * Only a "ready" brain can be exported — a half-built one would ship an empty guide.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getBrain } from "@/lib/brand/store";
import { buildBrandZip } from "@/lib/brand/export";
import { brandSlug } from "@/lib/brand/tokens";
import { siteToRead } from "../site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { property, refused } = await siteToRead(req.nextUrl.searchParams.get("property"));
  if (refused) return refused;

  const brain = await getBrain(property);
  if (!brain || brain.status !== "ready") return NextResponse.json({ error: "not_ready" }, { status: 404 });

  const zip = await buildBrandZip(brain);
  const filename = `${brandSlug(brain.name)}-brand-voice.zip`;

  return new NextResponse(Buffer.from(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(zip.length),
    },
  });
}
