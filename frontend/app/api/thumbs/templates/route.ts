import { type NextRequest, NextResponse } from "next/server";
import { listThumbTemplates, saveThumbTemplate } from "@/lib/thumbs/templates-store";
import { mirrorRemoteImage } from "@/lib/thumbs/files";
import { thumbFallbacks } from "@/lib/thumbs/discover";
import type { ThumbCandidate } from "@/lib/thumbs/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * GET  /api/thumbs/templates → the user's library.
 * POST /api/thumbs/templates → save one or MANY picked candidates.
 *
 * The multiselect popup posts an array, and each thumbnail is mirrored into the data dir
 * before the row is written: a template whose picture vanishes when the source video is
 * deleted is not a template. A candidate whose image cannot be fetched is skipped and
 * reported rather than saved with a broken cover.
 */
export async function GET() {
  return NextResponse.json({ templates: await listThumbTemplates() });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    candidates?: ThumbCandidate[];
    topic?: string;
  } | null;

  const candidates = Array.isArray(body?.candidates) ? body.candidates : [];
  if (!candidates.length) return NextResponse.json({ error: "no_candidates" }, { status: 400 });

  const saved = [];
  const failed: string[] = [];
  for (const c of candidates.slice(0, 40)) {
    if (!c?.videoId || !c?.thumbnail) {
      failed.push(c?.title ?? "unknown");
      continue;
    }
    const file = await mirrorRemoteImage(c.thumbnail, "youtube", thumbFallbacks(c.videoId));
    if (!file) {
      failed.push(c.title);
      continue;
    }
    const row = await saveThumbTemplate({
      sourceKey: c.videoId,
      origin: "youtube",
      name: c.title,
      channel: c.channel ?? null,
      topic: body?.topic ?? null,
      cover: file.url,
      sourceUrl: c.videoUrl,
      views: c.views ?? null,
    });
    if (row) saved.push(row);
    else failed.push(c.title);
  }

  return NextResponse.json({ saved, savedCount: saved.length, failed });
}
