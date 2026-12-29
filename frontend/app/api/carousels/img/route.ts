import { type NextRequest, NextResponse } from "next/server";
import { readCarouselImage } from "@/lib/ai/image";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/carousels/img?name=<uuid>.png
 * Serves a gpt-image-2 generated slide from SEOFY_DATA_DIR/carousel-images. Generated
 * images can't live in public/ — a built app only serves the files that were there when
 * it was built — so they're written to the data dir and streamed back here. Mirrors
 * GET /api/carousels/file, which does the same for user uploads.
 */
export async function GET(req: NextRequest) {
  const name = req.nextUrl.searchParams.get("name") || "";
  const buf = await readCarouselImage(name);
  if (!buf) return new NextResponse("not found", { status: 404 });
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
