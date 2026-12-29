import { type NextRequest, NextResponse } from "next/server";
import { saveCarouselFile } from "@/lib/carousels/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/carousels/upload (multipart, field "file") → { url, name, type }.
 * Accepts a PDF (source material) or an image (attached slide photo / brand logo).
 * Stored in the app data dir and served back via /api/carousels/file, because a built app
 * doesn't serve files added to public/ later.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "no_file" }, { status: 400 });
  if (file.size > 25 * 1024 * 1024) return NextResponse.json({ error: "too_large" }, { status: 413 });

  const { url } = await saveCarouselFile(await file.arrayBuffer(), { fileName: file.name, type: file.type });
  return NextResponse.json({ url, name: file.name, type: file.type });
}
