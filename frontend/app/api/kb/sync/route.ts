/**
 * POST /api/kb/sync → start a crawl, returns { jobId } immediately
 * GET  /api/kb/sync?jobId=… → poll that job's progress/result
 *
 * The crawl is fire-and-forget in lib/kb/jobs; the response never waits on it.
 * maxDuration is still 300 because the request handler shares the process with the
 * background work.
 *
 * A sync crawls the site, can spend the embeddings key and removes pages it no longer finds. So the
 * property has to be named, and connected (lib/gsc/requestSite): an index alone isn't enough.
 *
 * `max` is clamped to 20000 and the URL lists to 20000 entries — these come
 * straight from a text box in the UI and an unbounded value would crawl forever.
 */

import { NextResponse, type NextRequest } from "next/server";
import { siteToChange } from "@/lib/gsc/requestSite";
import { isNotSiteKb } from "@/lib/kb/property";
import { getKbSyncJob, startKbSync } from "@/lib/kb/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_URLS = 20_000;

interface SyncBody {
  property?: string | null;
  force?: boolean;
  max?: number;
  extraUrls?: unknown;
  sitemaps?: unknown;
  sourcesOnly?: boolean;
}

/** Accept only an array of non-empty strings, capped. */
function urlList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => String(entry).trim())
    .filter(Boolean)
    .slice(0, MAX_URLS);
}

export async function POST(req: NextRequest) {
  const body: SyncBody = await req.json().catch(() => ({}));
  if (typeof body.property === "string" && isNotSiteKb(body.property)) return NextResponse.json({ error: "not_a_knowledge_base" }, { status: 400 });
  const { property, refused } = await siteToChange(body.property);
  if (refused) return refused;

  const jobId = startKbSync(property, {
    force: !!body.force,
    max: typeof body.max === "number" && body.max > 0 ? Math.min(body.max, MAX_URLS) : undefined,
    extraUrls: urlList(body.extraUrls),
    sitemaps: urlList(body.sitemaps),
    sourcesOnly: !!body.sourcesOnly,
    // The user asked for this sync, and the page asks before one that spends the embeddings key:
    // it also gives vectors to the passages indexed without one.
    backfill: true,
  });
  return NextResponse.json({ jobId, property });
}

export async function GET(req: NextRequest) {
  const jobId = req.nextUrl.searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "no_job" }, { status: 400 });
  const job = getKbSyncJob(jobId);
  return job ? NextResponse.json(job) : NextResponse.json({ error: "not_found" }, { status: 404 });
}
