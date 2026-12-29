import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { recordSearch } from "@/lib/brain/ingest";
import { SEARCH_POSTS, xDataState, XOutOfCreditError, XReadError } from "@/lib/x/data-provider";
import { hashOf, sharedCheck } from "@/lib/x/paid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/trends/x — X search, 10 posts at a time, since each one that's read can cost money. `usd` is
 * what this one cost.
 *
 * The UI's filter toggles are compiled into X's own search operators rather than sent as
 * fields, so any X data provider (lib/x/data-provider) understands them:
 *   ?media=1      → filter:media        ?verified=1  → filter:verified
 *   ?noreplies=1  → -filter:replies     ?minfaves=N  → min_faves:N
 *
 * Live X data being off is NOT an error — X is an optional source, so it returns 200 with a
 * `note` saying so, and nothing is asked for.
 *
 * The search term (never the posts it returns) is remembered in the selected property's Brain
 * as "trends:x"; paging with a cursor is the same search and is not.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const nothing = { items: [], nextCursor: null, hasNext: false };
  const { provider, why } = await xDataState();
  if (!provider) return NextResponse.json({ ...nothing, note: why });

  const q = (params.get("q") ?? "").trim();
  if (!q) return NextResponse.json({ ...nothing, note: "Search a term or pick a trending topic." });

  const type = params.get("type") === "Latest" ? "Latest" : "Top";
  if (!params.get("cursor")) recordSearch(q, { scope: await activeScope(), source: "trends:x" });

  const parts = [q];
  if (params.get("media") === "1") parts.push("filter:media");
  if (params.get("verified") === "1") parts.push("filter:verified");
  if (params.get("noreplies") === "1") parts.push("-filter:replies");
  const minFaves = Number(params.get("minfaves"));
  if (Number.isFinite(minFaves) && minFaves > 0) parts.push(`min_faves:${Math.round(minFaves)}`);

  const ask = { query: parts.join(" "), type, limit: Math.max(SEARCH_POSTS, provider.pages.minSearch), cursor: params.get("cursor") ?? undefined } as const;
  try {
    // Two windows asking for the same at once pay once.
    return NextResponse.json(await sharedCheck(`x search ${hashOf([provider.id, ask])}`, 0, () => provider.search(ask)));
  } catch (err) {
    const message = (err as Error).message || "failed";
    const status = err instanceof XOutOfCreditError ? 402 : err instanceof XReadError ? (err.code === "wait" ? 429 : 400) : 502;
    return NextResponse.json({ ...nothing, error: message.slice(0, 300) }, { status });
  }
}
