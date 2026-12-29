/**
 * GET    /api/ai/chat/memory?property=…         — the chat's memory: the Brain of that property.
 * DELETE /api/ai/chat/memory?id=…&property=…    — forget one item of that Brain.
 *
 * AI chat's memory is the user's Brain for the selected property (lib/ai/tools/brain.ts,
 * lib/brain/context.ts). It needs only the local database — no embeddings key: without one
 * the Brain still records everything and chat still searches it by words. The GET reports the
 * two halves separately so the settings screen can say what an embeddings key would add
 * (semantic recall) without calling memory "not configured".
 *
 * Forgetting a whole Brain lives on the Brain page, where the user can see what goes;
 * a bare DELETE is refused rather than silently wiping a property's memory from a chat panel.
 */

import { type NextRequest, NextResponse } from "next/server";
import { dbReady } from "@/lib/db/pg";
import { embeddingsConfigured } from "@/lib/ai/embeddings";
import { historyStatus } from "@/lib/history/store";
import { getBrainNode, getBrainStats } from "@/lib/brain/graph";
import { forgetNode } from "@/lib/brain/store";
import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import { importChatMemoriesOnce } from "@/lib/brain/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scopeFrom = (req: NextRequest): string =>
  brainScopeOf((req.nextUrl.searchParams.get("property") ?? req.nextUrl.searchParams.get("scope") ?? "").slice(0, 300));

export async function GET(req: NextRequest) {
  const scope = scopeFrom(req);
  const [dbConfigured, embeddings, history] = await Promise.all([
    dbReady(),
    embeddingsConfigured(),
    historyStatus(),
  ]);
  // In the background: moving hundreds of old memories paces itself on embeddings, and the
  // chat screen must not show Memory as unavailable meanwhile.
  if (dbConfigured) void importChatMemoriesOnce();
  const stats = dbConfigured ? await getBrainStats(scope).catch(() => null) : null;

  return NextResponse.json({
    configured: dbConfigured,
    dbConfigured,
    embeddingsConfigured: embeddings,
    brain: {
      scope,
      label: scopeLabel(scope),
      nodes: stats?.nodes ?? 0,
      notes: stats?.byKind.note ?? 0,
      lastActivity: stats?.lastActivity ?? null,
    },
    history,
  });
}

export async function DELETE(req: NextRequest) {
  const id = (req.nextUrl.searchParams.get("id") ?? "").trim();
  if (!id) {
    return NextResponse.json(
      { error: "Forget a whole Brain from the Brain page.", href: "/brain" },
      { status: 400 },
    );
  }
  // Only something that belongs to this chat's Brain can be forgotten from here.
  const node = await getBrainNode(id, scopeFrom(req)).catch(() => null);
  if (!node) return NextResponse.json({ ok: false }, { status: 404 });
  return NextResponse.json({ ok: await forgetNode(node.id) });
}
