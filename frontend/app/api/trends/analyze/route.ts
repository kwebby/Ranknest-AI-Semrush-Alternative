import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { analyzeTrend } from "@/lib/trends/analyze";
import type { TrendItem } from "@/lib/trends/types";
import { recordTrend } from "@/lib/brain/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The plan itself (prompt, news top-up, parsing) lives in lib/trends/analyze.ts, shared with AI
// chat's trend_to_plan.
export type { ContentIdeaGroup, TrendAnalysis } from "@/lib/trends/analyze";

/**
 * POST /api/trends/analyze  { item, country? } → { analysis }
 *
 * Turn one trending item into a content plan. Items with fewer than three news stories are
 * topped up from Google News (past week) first — except X and RSS, where the item IS the post.
 */
export async function POST(req: NextRequest) {
  let body: { item?: TrendItem; country?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body.item?.title) return NextResponse.json({ error: "no_item" }, { status: 400 });

  const analysis = await analyzeTrend(body.item, { country: body.country });
  // Only a real analysis is worth remembering — not the "couldn't analyze" fallback.
  if (analysis.angles.length || analysis.contentIdeas.length) {
    recordTrend({
      // Analysed while this property was selected, so it is part of that property's Brain.
      scope: await activeScope(),
      title: body.item.title,
      url: body.item.url ?? null,
      source: body.item.source,
      subtitle: body.item.subtitle ?? null,
      summary: analysis.summary,
      angles: analysis.angles,
    });
  }
  return NextResponse.json({ analysis });
}
