import { type NextRequest, NextResponse } from "next/server";
import { templateSlides } from "@/lib/carousels/files";
import { deleteTemplate } from "@/lib/carousels/templates-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** GET /api/carousels/templates/<id> → { slides }: every slide of a template, in order. Empty when its files are gone. */
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  return NextResponse.json({ slides: await templateSlides(id) });
}

/**
 * DELETE /api/carousels/templates/<id> → { ok: true }
 * Idempotent — the uploaded slide images are intentionally left in the data dir so a mis-click
 * doesn't destroy the originals.
 */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  await deleteTemplate(id);
  return NextResponse.json({ ok: true });
}
