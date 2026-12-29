import { type NextRequest, NextResponse } from "next/server";
import { badHostResponse, isAllowedHost } from "@/lib/http/sameOrigin";
import { getRenderDoc } from "@/lib/reports/docs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reports/render/<docId>?t=<render token>
 *
 * Serves one render-ready report document (lib/reports/docs.ts), once per token: to the hidden
 * browser window that prints it (lib/pdf/print.ts), to an in-app preview frame, or to the user's
 * browser for its own Save as PDF.
 *
 * The document is our own template output, but it carries crawled titles, anchors and AI text, so
 * it is served inert. The CSP allows no script, no connection, no frame, no form and no <base>,
 * and lets images, styles and fonts come only from data: URIs or this server; frame-ancestors
 * keeps another site from framing it. The print window also runs with JavaScript off and its own
 * request filter, so neither layer depends on the other.
 *
 * `sandbox`, with no allow-* token, is for everywhere else the document opens: a preview frame in
 * the app window, or a browser tab doing Save as PDF. No other directive stops a
 * <meta http-equiv="refresh"> (one that slipped past the template's escaping sent a plain window
 * to another site), a target=_blank popup or a link that navigates the top window; the sandbox
 * stops all three. It also gives the document an opaque origin, which printing does not mind:
 * images and stylesheets from this server still load and data: fonts embed. A font file from
 * this server would not (to an opaque origin it is a cross-origin font), which is why templates
 * inline theirs. A preview <iframe> still needs its own sandbox="" attribute: this header
 * sandboxes this response only, the attribute every page the frame goes on to.
 *
 * Read-only, but the token makes it single use: 401 for a token that is wrong, spent or expired,
 * 404 for a document that does not exist or is past its hour.
 */

const CSP = [
  "default-src 'none'",
  "img-src data: 'self'",
  "style-src 'unsafe-inline' 'self'",
  "font-src data: 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "sandbox",
].join("; ");

function refusal(status: number, message: string): NextResponse {
  return new NextResponse(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ docId: string }> }) {
  // middleware.ts refuses other hosts too; repeated so a client's report stays private if it fails open.
  if (!isAllowedHost(req)) return badHostResponse();
  // Nothing legitimate reaches a report from another site: the print window and a pasted URL say
  // "none", the preview frame "same-origin". A cross-site request would only spend the token.
  if ((req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase() === "cross-site") {
    return refusal(403, "This report can only be opened from RanknestAI.");
  }
  const { docId } = await params;
  const found = await getRenderDoc(docId, req.nextUrl.searchParams.get("t") ?? "");
  if (!found.ok) {
    return found.reason === "not_found"
      ? refusal(404, "This report is no longer available. Generate it again.")
      : refusal(401, "This report link has already been used or has expired.");
  }
  return new NextResponse(found.html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
