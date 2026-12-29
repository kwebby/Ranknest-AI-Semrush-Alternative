/**
 * POST /api/brand/lint { text, property? } → robotic-word + structural-tell report.
 *
 * With no `property` it lints against the global robotic-word list. With one, and only
 * if that brand actually has a list of its own, it lints against the brand's effective
 * blocked words (banned + custom − allowed) instead — so a brand that allow-listed
 * "leverage" stops seeing it flagged. A site the account doesn't have is refused (../site), never
 * checked against another site's words.
 */

import { type NextRequest, NextResponse } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { lintText, ROBOTIC_WORDS } from "@/lib/brand/lint";
import { getBrain } from "@/lib/brand/store";
import { effectiveBannedWords } from "@/lib/brand/banned-words";
import { siteToRead } from "../site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { text?: unknown; property?: unknown };
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return NextResponse.json({ matches: [], total: 0, wordCount: 0, density: 0 });

  let words = ROBOTIC_WORDS;
  if (namesProperty(body.property)) {
    const { property, refused } = await siteToRead(body.property);
    if (refused) return refused;
    const brain = await getBrain(property);
    if (brain && (brain.bannedWords.length || brain.customWords.length)) {
      words = effectiveBannedWords(brain);
    }
  }

  return NextResponse.json(lintText(text, words));
}
