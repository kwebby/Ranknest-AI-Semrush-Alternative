import { NextResponse, type NextRequest } from "next/server";
import {
  badHostResponse,
  crossSiteResponse,
  isAllowedHost,
  isCrossSiteRequest,
  isCrossSiteWrite,
  isMisusedAsFile,
  isSpendingRead,
  isUnvouchedProgram,
  secretRequiredResponse,
} from "@/lib/http/sameOrigin";

/**
 * The checks every request passes first. RanknestAI has no sign-in, so these are what keep a web page
 * the user happens to visit away from their keys and data. The reasons are in lib/http/sameOrigin.ts.
 *
 * 1. Host. The server listens on this machine only, so a request whose `Host` names anything but
 *    127.0.0.1, localhost or [::1] came from a DNS-rebound page (attacker.example:7171 now resolving
 *    to 127.0.0.1). The browser treats that page as same-origin with the app and lets it read every
 *    response: API keys through a settings export, the whole database through a backup download.
 *    RANKNEST_ALLOWED_HOSTS adds names the owner chose. The same check is repeated for every write.
 * 2. Tags that load files may only load the routes that send pictures.
 * 3. Cross-site writes to /api/**. Any page can POST to a local address without asking, so every POST,
 *    PUT, PATCH or DELETE the browser marks as another page's is refused, in one place, so a route
 *    can't forget. "Another page" includes another app on this machine on a different port. Requests
 *    with no Sec-Fetch-Site and no Origin are programs (the Search Console webhook, a scheduler, curl)
 *    and pass. The body is never read, so the app's own uploads pass.
 * 4. Cross-site reads that spend. Reads are let by, because Google's OAuth return is a cross-site GET,
 *    but a few spend on every call and an <img> on any page can send one. A request with no browser
 *    headers at all must present a secret for those: the server's own crawlers send none, and a crawled
 *    page could aim one at /api/cron.
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (!isAllowedHost(req)) {
    if (pathname.startsWith("/api/")) return badHostResponse();
    return new NextResponse("RanknestAI answers at http://localhost only. To use another address, see RANKNEST_ALLOWED_HOSTS in the README.", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  // A picture tag and the like may only load routes that send pictures, even in the app's own pages.
  if (isMisusedAsFile(req)) return new NextResponse(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (isCrossSiteWrite(req)) return crossSiteResponse();
  if (isSpendingRead(req) && isCrossSiteRequest(req)) return crossSiteResponse();
  // No browser headers at all is a program — or one of this server's own crawlers aimed back at it
  // by a page or a sitemap (Node's fetch sends neither header). A read that spends wants a secret.
  if (isSpendingRead(req) && isUnvouchedProgram(req)) return secretRequiredResponse();

  return NextResponse.next();
}

/**
 * `/api/backup/upload` is left out on purpose. For every path this middleware runs on, Next
 * copies the request body so the middleware could read it, and that copy stops at 10 MB and
 * silently ENDS the body the route sees there — a 14 MB backup arrived as 10 MB and later read
 * as "damaged". The route repeats this file's checks itself (host and cross-site; see
 * app/api/backup/upload/route.ts).
 */
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/backup/upload).*)"] };
