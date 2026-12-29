import { type NextRequest, NextResponse } from "next/server";
import { readCarouselFile, mimeFor } from "@/lib/carousels/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/carousels/file?name=<stored name>
 * Serves a user-uploaded carousel asset (attached slide photo, brand logo, template
 * slide, PDF) from the app data dir. Uploads can't live in public/ — a built app only
 * serves the files that were there when it was built — so they're written to SEOFY_DATA_DIR/carousel-files and streamed back here. Mirrors
 * GET /api/carousels/img, which does the same for generated slides.
 */
export async function GET(req: NextRequest) {
  const name = req.nextUrl.searchParams.get("name") || "";
  const buf = await readCarouselFile(name);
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
