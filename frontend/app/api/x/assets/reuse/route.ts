/**
 * Put already-used sources back in circulation.
 *
 * Material is marked used once it has fed a draft, so "generate from your index" does not
 * return the same chunks forever. That is right by default and wrong occasionally — a source
 * worth three posts should not be spent after one — so this is the explicit undo.
 *
 * POST /api/x/assets/reuse  { property, urls? }
 */

import { NextResponse } from "next/server";
import { resetSourcesUsed } from "@/lib/kb/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { property?: string; urls?: string[] };
  if (!b.property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const n = await resetSourcesUsed(b.property, b.urls);
  return NextResponse.json({ reset: n });
}
