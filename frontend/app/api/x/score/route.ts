/**
 * Score a draft against the fitted virality model.
 *
 * POST /api/x/score  { text, mediaCount?, isThread?, externalUrls?, followers? }
 *
 * Returns BOTH lanes. Reach and saves invert for most rules — single_line is +169.5% reach and
 * -32.4% saves — so returning one blended number would hide the trade-off the user is making.
 *
 * Pure computation: no network, no cost, no key required.
 */

import { NextResponse } from "next/server";
import { scoreBothLanes } from "@/lib/x/score/score";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    text?: string; mediaCount?: number; isThread?: boolean;
    externalUrls?: string[]; followers?: number;
  };
  const text = body.text ?? "";
  if (!text.trim()) return NextResponse.json({ error: "text required" }, { status: 400 });

  const { reach, saves } = scoreBothLanes(
    {
      text,
      mediaCount: body.mediaCount ?? 0,
      isThread: !!body.isThread,
      externalUrls: body.externalUrls ?? [],
    },
    { followers: body.followers ?? null },
  );
  return NextResponse.json({ reach, saves });
}
