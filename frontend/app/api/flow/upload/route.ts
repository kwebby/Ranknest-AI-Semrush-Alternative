import { NextRequest, NextResponse } from "next/server";
import { saveCarouselFile } from "@/lib/carousels/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** 100 MB — the canvas accepts photos and PDFs, not video. */
const MAX_BYTES = 0x6400000;

/**
 * POST /api/flow/upload (multipart) → { url, name, type }
 *
 * Backs the drag-and-drop image node. The returned URL goes straight into the node's
 * data and is rendered by an <img>, so it has to be servable for the life of the flow.
 *
 * Uploads go to SEOFY_DATA_DIR, never to `public/`: Next's production server only serves the
 * `public/` files that were there at build time, so an uploaded image there would answer 404. They
 * are streamed back through /api/carousels/file, the same path carousel assets take.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "no_file" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }

  const stored = await saveCarouselFile(await file.arrayBuffer(), {
    fileName: file.name,
    type: file.type,
  });

  return NextResponse.json({ url: stored.url, name: file.name, type: file.type });
}
