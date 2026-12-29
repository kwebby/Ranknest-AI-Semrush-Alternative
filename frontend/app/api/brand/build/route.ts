/**
 * POST /api/brand/build  { property }  → { jobId, property } — starts a build.
 * GET  /api/brand/build?jobId=…       → that job's live state, for polling.
 *
 * A build renders the site in a headless browser and runs an LLM pass, so it never
 * completes inside one request; the work lives in lib/brand/jobs.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getBrandJob, startBrandBuild } from "@/lib/brand/jobs";
import { siteToChange } from "../site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { property?: string | null };
  // A build spends the user's AI key, so it has to name a site the account has.
  const { property, refused } = await siteToChange(body.property);
  if (refused) return refused;
  const jobId = startBrandBuild(property);
  return NextResponse.json({ jobId, property });
}

export async function GET(req: NextRequest) {
  const jobId = req.nextUrl.searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "no_job" }, { status: 400 });
  const job = getBrandJob(jobId);
  if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(job);
}
