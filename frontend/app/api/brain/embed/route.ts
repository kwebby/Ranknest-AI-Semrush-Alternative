/**
 * POST /api/brain/embed { scope?, batch? } → { embedded, remaining } — "Add meaning-based search"
 * on the Brain page: give up to `batch` (≤100) of this Brain's run summaries their vectors.
 *
 * Summaries indexed without one (no embeddings key then, or written by unattended work, which
 * never spends — lib/ai/no-spend) are found by keywords only. This SPENDS the user's embeddings
 * key, so only the Brain page calls it, after its confirm says what it costs; the page loops
 * batch by batch so no single request holds the database for long. `refused` means the batch's
 * embeddings calls all failed (the key refused, or out of credits): the page says so and stops.
 * `embedded: 0` without `refused` means nothing more could be embedded; the page just stops.
 */

import { type NextRequest, NextResponse } from "next/server";
import { brainScopeOf } from "@/lib/brain/scope";
import { countUnembedded, embedMissing } from "@/lib/brain/ingest";
import { embeddingsConfigured } from "@/lib/ai/embeddings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { scope?: unknown; batch?: unknown };
  const scope = brainScopeOf(typeof body.scope === "string" ? body.scope.slice(0, 300) : "");
  if (!(await embeddingsConfigured().catch(() => false))) {
    return NextResponse.json(
      { error: "no_key", message: "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search." },
      { status: 400 },
    );
  }
  const raw = Number(body.batch);
  const batch = Number.isFinite(raw) && raw > 0 ? Math.min(100, Math.floor(raw)) : 50;
  const { embedded, failed } = await embedMissing({ scope, limit: batch });
  return NextResponse.json({ embedded, remaining: await countUnembedded(scope), refused: failed > 0 && embedded === 0 });
}
