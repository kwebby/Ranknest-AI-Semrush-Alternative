import { type NextRequest, NextResponse } from "next/server";
import { siteToChange } from "@/lib/gsc/requestSite";
import { startAnalysis } from "@/lib/internal-links/jobs";
import type { IlSource } from "@/lib/internal-links/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SOURCES: IlSource[] = ["gsc", "kb", "sitemap"];

/**
 * POST /api/internal-links/job { property, source? } → { jobId }
 *
 * Starts a full site analysis and returns immediately — it crawls every page and takes
 * minutes, so the client polls /api/internal-links/status with the id. The
 * property has to be named, as it's crawled (lib/gsc/requestSite). An unknown source
 * silently falls back to "gsc" rather than erroring.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { property?: string; source?: string };
  const { property, refused } = await siteToChange(body?.property);
  if (refused) return refused;

  const source = SOURCES.includes(body.source as IlSource) ? (body.source as IlSource) : "gsc";
  const jobId = startAnalysis(property, source);
  return NextResponse.json({ jobId });
}
