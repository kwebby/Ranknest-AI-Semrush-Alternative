import { NextResponse } from "next/server";
import { removeThumbTemplate } from "@/lib/thumbs/templates-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELETE /api/thumbs/templates/<id-or-sourceKey> — idempotent.
 *
 * The mirrored image is deliberately LEFT on disk, matching the carousel behaviour: a
 * mis-click removes the row, not the original artwork.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  await removeThumbTemplate(decodeURIComponent(id));
  return NextResponse.json({ ok: true });
}
