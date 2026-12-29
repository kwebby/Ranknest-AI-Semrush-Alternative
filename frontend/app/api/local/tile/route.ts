/**
 * GET /api/local/tile?z=&x=&y=&theme=light|dark[&lang=en-GB]&k=<picture key>
 *
 * One Google map tile for the Local maps (lib/local/tiles), fetched with the user's own Maps key. Each
 * one is billed to that key, so the route answers only an address the app's own code made (the picture
 * key, lib/pictures/key.ts: components/local/map/tiles.ts adds it), and lib/http/sameOrigin lets an <img>
 * or an SVG <image> load it (PICTURE_ROUTES).
 *
 * - 204 with no body when no Maps key is saved: the page keeps its drawn map.
 * - Google's bytes, content type, Cache-Control and ETag, passed on as they are; 304 when the page's copy is
 *   still good. Nothing is kept on this server or on disk.
 * - 400 for a tile that doesn't exist, 403 without the key, 404 where Google has no tile, 429 while Google's
 *   quota is used up, 502 or 503 for other trouble. X-Tile-Problem names it; the key never appears.
 */
import { NextResponse, type NextRequest } from "next/server";
import { crossSiteResponse, isCrossSiteRequest } from "@/lib/http/sameOrigin";
import { TileError, fetchTile, validTile, type TileTheme } from "@/lib/local/tiles";
import { hasPictureKey } from "@/lib/pictures/key";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const empty = (status: number, headers: Record<string, string> = {}) => new NextResponse(null, { status, headers: { ...NO_STORE, ...headers } });

/** Digits only, so "1e1", " 3" and "0x2" aren't read as numbers. */
const whole = (raw: string | null, digits: number): number => (raw !== null && new RegExp(`^\\d{1,${digits}}$`).test(raw) ? Number(raw) : NaN);

const STATUS: Record<TileError["problem"], number> = { no_key: 204, key_refused: 502, not_enabled: 502, billing: 502, quota: 429, unavailable: 503, bad_answer: 502 };

export async function GET(req: NextRequest) {
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  if (!hasPictureKey(req)) return empty(403);
  const q = req.nextUrl.searchParams;
  const z = whole(q.get("z"), 2), x = whole(q.get("x"), 8), y = whole(q.get("y"), 8);
  const theme = (q.get("theme") ?? "light") as TileTheme;
  if (!validTile(z, x, y) || (theme !== "light" && theme !== "dark")) return empty(400);

  try {
    const tile = await fetchTile(z, x, y, theme, { lang: q.get("lang"), ifNoneMatch: req.headers.get("if-none-match"), signal: req.signal });
    // Google's own caching rules, or none at all when it sent none.
    const cache = { "Cache-Control": tile.cacheControl ?? "no-store", ...(tile.etag ? { ETag: tile.etag } : {}) };
    if (tile.status !== 200 || !tile.bytes || !tile.type) return empty(tile.status, cache);
    return new NextResponse(tile.bytes as BodyInit, {
      headers: {
        ...cache,
        "Content-Type": tile.type,
        "X-Content-Type-Options": "nosniff",
        // Opened by itself, a picture of the app's own origin runs nothing and loads nothing. (It applies once
        // next.config.ts leaves this route's CSP to it, as it does for /api/picture: OWN_CSP.)
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
      },
    });
  } catch (err) {
    if (err instanceof TileError) return empty(STATUS[err.problem], err.problem === "no_key" ? {} : { "X-Tile-Problem": err.problem });
    if (req.signal.aborted) return empty(499);
    return empty(500);
  }
}
