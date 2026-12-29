/**
 * GET /api/ai/chat/search?q=<words>[&property=<siteUrl>|&all=1] → { results: ChatSearchHit[] }
 *
 * The AI chat rail's search box: saved chats whose title OR messages contain the words,
 * newest first, each with a snippet around the words when they were found in a message
 * (lib/ai/agent/chatSearch.ts). `property` is the header's property — its Brain's chats, "" for
 * General — and `all=1` is the rail's "All properties", which lists every chat as the rail already
 * does. Read-only; the middleware refuses a rebound Host.
 */

import { type NextRequest, NextResponse } from "next/server";
import { brainScopeOf } from "@/lib/brain/scope";
import { searchChats } from "@/lib/ai/agent/chatSearch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim();
  if (q.length > 200) return NextResponse.json({ error: "too_long", message: "Search for fewer words." }, { status: 400, headers: NO_STORE });
  if (!q) return NextResponse.json({ results: [] }, { headers: NO_STORE });
  const all = params.get("all") === "1" || params.get("all") === "true";
  const property = params.get("property");
  if (property !== null && property.length > 500) return NextResponse.json({ error: "bad_property" }, { status: 400, headers: NO_STORE });
  try {
    const results = await searchChats(q, { scope: all ? null : brainScopeOf(property ?? "") });
    return NextResponse.json({ results }, { headers: NO_STORE });
  } catch (err) {
    console.error("[ai/chat/search] failed:", (err as Error).message);
    return NextResponse.json({ error: "search_failed", message: "Couldn't search your chats. Try again." }, { status: 500, headers: NO_STORE });
  }
}
