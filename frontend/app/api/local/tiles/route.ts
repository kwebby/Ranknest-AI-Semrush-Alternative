/**
 * Google map tiles for the Local maps: whether they can be shown, and the attribution for a viewport.
 *
 * GET /api/local/tiles[?theme=light|dark&lang=en-GB]
 *   → { available: true, maxZoom, tilesToday } or { available: false, problem, reason, detail?, maxZoom, tilesToday }
 *   With a Maps key saved, this asks Google for a map session (POST createSession), which Google doesn't bill
 *   or count against the daily quota, and keeps it for the tiles. It never fetches a tile. Without a key it asks
 *   nothing. `tilesToday` is how many tile requests this server has sent Google today (in memory).
 *
 * GET /api/local/tiles?viewport=1&zoom=&north=&south=&east=&west=[&theme=&lang=]
 *   → { copyright, maxZoom } — the data attribution Google asks the map to show beside "Google Maps", and the
 *   highest zoom it has tiles for there. { copyright: null, problem, reason } when it can't be had. Free too.
 *
 * Read by components/local/map/tiles.ts (useTiles, useCopyright). A page on another site gets a 403.
 */
import { NextResponse, type NextRequest } from "next/server";
import { crossSiteResponse, isCrossSiteRequest } from "@/lib/http/sameOrigin";
import { MAX_ZOOM, TileError, tileStatus, validViewport, viewportInfo, type TileTheme } from "@/lib/local/tiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** A number as written in an address: digits, a sign and a point only. */
const num = (raw: string | null): number => (raw !== null && /^-?\d{1,3}(\.\d{1,12})?$/.test(raw) ? Number(raw) : NaN);

export async function GET(req: NextRequest) {
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  const q = req.nextUrl.searchParams;
  const theme = (q.get("theme") ?? "light") as TileTheme;
  if (theme !== "light" && theme !== "dark") return NextResponse.json({ error: "theme is light or dark" }, { status: 400, headers: NO_STORE });
  const lang = q.get("lang");

  if (q.get("viewport") === null) return NextResponse.json(await tileStatus(theme, lang), { headers: NO_STORE });

  const box = { zoom: num(q.get("zoom")), north: num(q.get("north")), south: num(q.get("south")), east: num(q.get("east")), west: num(q.get("west")) };
  if (!validViewport(box)) {
    return NextResponse.json({ error: `zoom (0–${MAX_ZOOM}), north, south (−90 to 90) and east, west (−180 to 180) are required` }, { status: 400, headers: NO_STORE });
  }
  try {
    return NextResponse.json(await viewportInfo(box, theme, lang), { headers: NO_STORE });
  } catch (err) {
    const e = err instanceof TileError ? err : new TileError("unavailable");
    return NextResponse.json({ copyright: null, problem: e.problem, reason: e.message }, { headers: NO_STORE });
  }
}
