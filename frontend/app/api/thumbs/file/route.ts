import { type NextRequest, NextResponse } from "next/server";
import { mimeFor, readThumbFile } from "@/lib/thumbs/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/thumbs/file?name=<stored name>
 * Streams a template image out of SEOFY_DATA_DIR. These cannot live in public/ — that
 * directory is only served as it was at build time.
 */
export async function GET(req: NextRequest) {
  const name = req.nextUrl.searchParams.get("name") || "";
  const buf = await readThumbFile(name);
  if (!buf) return new NextResponse("not found", { status: 404 });
  const type = mimeFor(name);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ...uploadSafety(type),
    },
  });
}

/**
 * An uploaded SVG opened on its own (not through an <img>) is a document of the app's own origin
 * and could run script as the user: sandboxed, it runs in a unique origin with scripts off.
 * Through an <img> it renders the same, as images never run script (the Library's file route does
 * this too). A type no browser should show is a download. next.config.ts leaves this route's CSP
 * to it (OWN_CSP).
 */
function uploadSafety(type: string): Record<string, string> {
  if (type === "image/svg+xml") return { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'" };
  if (type === "application/octet-stream") return { "Content-Disposition": "attachment" };
  return {};
}
