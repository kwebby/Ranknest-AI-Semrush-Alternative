import { NextRequest, NextResponse } from "next/server";
import { scoreContent } from "@/lib/flow/score";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ScoreBody = {
  markdown?: unknown;
  keyword?: string;
  internalLinks?: number;
  entities?: unknown;
};

/**
 * POST /api/flow/score → the score badge + up to six fix-it notes for a node. The scoring itself
 * (SEO / GEO / readability, instant and model-free) is lib/flow/score, shared with AI chat's
 * flow_score.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as ScoreBody;
  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  return NextResponse.json(
    scoreContent(markdown, {
      keyword: body.keyword,
      internalLinks: body.internalLinks,
      entities: Array.isArray(body.entities) ? (body.entities as string[]) : undefined,
    }),
  );
}
