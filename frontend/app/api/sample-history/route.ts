/**
 * POST /api/sample-history { items: [{ kind, id, at, last? }] } → { items: [{ kind, id, from, to, changed }] }
 *
 * Demo mode only: dates items the filler made (sample/seed/fill.mjs), so the demo has a past (sample/backdate.ts).
 * It only changes dates, only on the items named, and all of them or none. Anything not right is refused: 400 for a
 * bad request, date or kind, 404 when an item doesn't exist, 409 for one that can't be moved.
 * In the normal app this route doesn't exist (404), and nothing in sample/ is loaded.
 */
import { NextResponse, type NextRequest } from "next/server";
import { pg } from "@/lib/db/pg";
import { crossSiteResponse, isCrossSiteRequest, refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
const MOST_BYTES = 256 * 1024;

export async function POST(req: NextRequest) {
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  if (process.env.RANKNEST_SAMPLE !== "1") return new NextResponse(null, { status: 404, headers: HEADERS });
  const { backdate, readMoves, Refused } = await import("@/sample/backdate");
  const refused = refuseCrossSite(req); // this computer's own addresses, and JSON only
  if (refused) return refused;
  const text = await req.text();
  if (Buffer.byteLength(text) > MOST_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413, headers: HEADERS });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: HEADERS });
  }
  try {
    const now = Date.now(), moves = readMoves(body, now), db = await pg();
    if (!db) return NextResponse.json({ error: "no_db" }, { status: 503, headers: HEADERS });
    return NextResponse.json({ items: await backdate(db, moves, now) }, { headers: HEADERS });
  } catch (err) {
    if (err instanceof Refused) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status, headers: HEADERS });
    console.error("[demo mode] dating items failed:", (err as Error).message);
    return NextResponse.json({ error: "failed", message: "Nothing was changed." }, { status: 500, headers: HEADERS });
  }
}
