import { type NextRequest, NextResponse } from "next/server";
import { StaleCarouselError, deleteCarousel, getCarousel, updateCarousel, type UpdateCarouselInput } from "@/lib/carousels/store";
import { forgetCarousel, recordCarousel } from "@/lib/brain/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/carousels/<id> → { doc }
 * `id` may be the uuid or the short `seq` number shown in the URL bar.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const doc = await getCarousel(id);
  return doc ? NextResponse.json({ doc }) : NextResponse.json({ error: "not_found" }, { status: 404 });
}

/**
 * PUT /api/carousels/<id> — partial update (title, slides, brand, credit, …) → { doc }.
 * Unlike GET this takes the uuid only; a missing DB also surfaces as 404.
 *
 * `ifUpdatedAt` (the `updatedAt` of the copy the editor holds) refuses a stale write: when AI
 * chat or a painted slide saved the carousel since, the answer is 409 `stale` with the stored
 * `doc`, nothing is written, and the editor merges it in instead of saving its older copy over it.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let patch: UpdateCarouselInput & { ifUpdatedAt?: unknown } = {};
  try {
    patch = (await req.json()) as UpdateCarouselInput;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const ifUpdatedAt = typeof patch.ifUpdatedAt === "string" ? patch.ifUpdatedAt : null;
  let doc: Awaited<ReturnType<typeof updateCarousel>>;
  try {
    doc = await updateCarousel(id, patch, { ifUpdatedAt });
  } catch (err) {
    if (err instanceof StaleCarouselError) return NextResponse.json({ error: "stale", doc: err.current }, { status: 409 });
    throw err;
  }
  // The editor saves on every change; the Brain keeps one node and refreshes it when what it
  // remembers (title, slide count, rendered slides) actually changed.
  if (doc) recordCarousel(doc);
  return doc ? NextResponse.json({ doc }) : NextResponse.json({ error: "not_found" }, { status: 404 });
}

/**
 * DELETE /api/carousels/<id> → { ok: true }. Idempotent — deleting a missing row is not an error.
 * The Brain forgets it too: a deleted carousel must not keep being offered to chat.
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await deleteCarousel(id);
  await forgetCarousel(id);
  return NextResponse.json({ ok: true });
}
