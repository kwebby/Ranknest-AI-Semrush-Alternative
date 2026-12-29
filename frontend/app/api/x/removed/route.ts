/**
 * Posts and people removed from this copy (lib/x/removal).
 *
 * GET     what was removed, newest first
 * POST    { kind: "post" | "person", what: a link, an id or an @handle }: removes it from everything kept here
 * DELETE  { kind, ref }: it can be read from X again. What was removed doesn't come back by itself
 */

import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { failed, noDatabase } from "@/lib/x/http";
import { RemovalError, removeFromCopy, targetOf } from "@/lib/x/removal";
import { allowAgain, listRemoved, type RemovedKind } from "@/lib/x/removed";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const kindOf = (kind: unknown): RemovedKind | null => (kind === "post" || kind === "person" ? kind : null);

export async function GET() {
  try {
    const down = await noDatabase();
    if (down) return down;
    return NextResponse.json({ items: await listRemoved() });
  } catch (err) {
    return failed(err);
  }
}

export async function POST(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { kind?: unknown; what?: unknown } | null;
  const kind = kindOf(body?.kind);
  const target = kind && typeof body?.what === "string" ? targetOf(kind, body.what) : null;
  if (!target) {
    const message = kind === "person"
      ? "That isn't an X account. Use its @handle, a link to its profile, or its id."
      : "That isn't a post on X. Use the post's link, or the number at the end of it.";
    return NextResponse.json({ error: "not_found", message }, { status: 400 });
  }
  try {
    const down = await noDatabase();
    if (down) return down;
    const removed = await removeFromCopy(target);
    return NextResponse.json({ ok: true, removed, items: await listRemoved() });
  } catch (err) {
    if (err instanceof RemovalError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    return failed(err);
  }
}

export async function DELETE(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { kind?: unknown; ref?: unknown } | null;
  const kind = kindOf(body?.kind);
  if (!kind || typeof body?.ref !== "string") return NextResponse.json({ error: "kind and ref required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    await allowAgain(kind, body.ref);
    return NextResponse.json({ ok: true, items: await listRemoved() });
  } catch (err) {
    return failed(err);
  }
}
