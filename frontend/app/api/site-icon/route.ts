import { NextResponse, type NextRequest } from "next/server";
import { crossSiteResponse, isCrossSiteRequest } from "@/lib/http/sameOrigin";
import { hasPictureKey } from "@/lib/pictures/key";
import { siteHost } from "@/lib/site-icons/host";
import { getSiteIcon } from "@/lib/site-icons/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One see-through pixel. An error status would fill the console, and the letter underneath shows through this instead. */
const BLANK = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/**
 * GET /api/site-icon?d=<host>[&cached=1]&k=<key>
 * A website's own icon (lib/site-icons/store). `cached=1` never contacts the website. Another site's page
 * can't use this to make the app fetch things, and neither can an address in an AI's answer or in saved
 * data: only the app's own code knows the key (lib/pictures/key).
 */
export async function GET(req: NextRequest) {
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  if (!hasPictureKey(req)) return new NextResponse(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  const host = siteHost(req.nextUrl.searchParams.get("d"));
  if (!host) return new NextResponse("not a website", { status: 400 });
  const cachedOnly = req.nextUrl.searchParams.get("cached") === "1";
  const answer = await getSiteIcon(host, { cachedOnly });
  if (answer.state !== "found") {
    return new NextResponse(new Uint8Array(BLANK), {
      headers: { "Content-Type": "image/gif", "X-Content-Type-Options": "nosniff", "Cache-Control": answer.state === "none" ? "private, max-age=3600" : "no-store" },
    });
  }
  return new NextResponse(new Uint8Array(answer.icon.buf), {
    headers: {
      "Content-Type": answer.icon.type,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=604800",
      // Opened by itself, an SVG icon would be a page of the app's own origin. This keeps it from running anything.
      // (next.config.ts leaves this route's CSP to it: OWN_CSP.)
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
    },
  });
}
