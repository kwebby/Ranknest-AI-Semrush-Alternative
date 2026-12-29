import { NextResponse, type NextRequest } from "next/server";
import { fetchPublicBytes, publicHttpUrl } from "@/lib/http/publicUrl";
import { crossSiteResponse, isCrossSiteRequest } from "@/lib/http/sameOrigin";
import { hasPictureKey } from "@/lib/pictures/key";
import { MAX_PICTURE_BYTES, pictureType } from "@/lib/pictures/type";
import { siteHost } from "@/lib/site-icons/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AT_ONCE = 8;
const MAX_WAITING = 100;
let running = 0;
const queue: (() => void)[] = [];

const failed = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * GET /api/picture?u=<address>&k=<key>
 * A picture from a public website, for pictureUrl (lib/pictures/url). The app fetches it, so the website
 * gets no cookies and can't tell which page the user is on. The address goes through lib/http/publicUrl,
 * which refuses private and local addresses on every hop. Only a real picture is sent on, and the browser
 * keeps it for a day. Another website can't use this to make the app fetch things, and neither can an address
 * in an AI's answer or in saved data: only the app's own code knows the key (lib/pictures/key).
 */
export async function GET(req: NextRequest) {
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  if (!hasPictureKey(req)) return failed(403);
  const raw = req.nextUrl.searchParams.get("u") ?? "";
  const url = raw.length <= 2048 && siteHost(raw) ? publicHttpUrl(raw) : null;
  if (!url) return failed(400);
  if (running >= AT_ONCE) {
    if (queue.length >= MAX_WAITING) return failed(503);
    await new Promise<void>((next) => queue.push(next));
  } else running += 1;
  try {
    if (req.signal.aborted) return failed(499);
    const got = await fetchPublicBytes(url.toString(), {
      maxBytes: MAX_PICTURE_BYTES,
      timeoutMs: 10_000,
      signal: req.signal,
      accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml;q=0.8",
    });
    const type = got && pictureType(got.buf);
    if (!got || !type) return failed(404);
    return new NextResponse(new Uint8Array(got.buf), {
      headers: {
        "Content-Type": type,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=86400",
        // Opened by itself, an SVG would be a page of the app's own origin. This keeps it from running or
        // loading anything. (next.config.ts leaves this route's CSP to it: OWN_CSP.)
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
      },
    });
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}
