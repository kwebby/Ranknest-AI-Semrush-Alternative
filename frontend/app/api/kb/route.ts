/**
 * GET    /api/kb  → index status for a property (page/chunk/token counts, last sync)
 * DELETE /api/kb  → wipe that property's index
 *
 * `configured` means the KB can actually be built: Postgres is up. It's reported separately from
 * the counts so the UI can tell "not set up yet" apart from "set up, nothing synced". An
 * embeddings key is not required: without one (`semantic: false`) pages are indexed for keyword
 * search only, and `unembedded` counts the chunks a sync with a key would give vectors to.
 * GET reads the first property when none is named. DELETE never does.
 * `embeddingsVia` names the key a sync spends ("OpenAI" / "OpenRouter"), for the page's ask.
 */

import { NextResponse, type NextRequest } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteToRead } from "@/lib/gsc/requestSite";
import { isNotSiteKb, kbToUse } from "@/lib/kb/property";
import { clearKnowledgeBase, getKbStats } from "@/lib/kb/store";
import { forgetKbSync } from "@/lib/brain/activity";
import { dbReady } from "@/lib/db/pg";
import { embeddingSource } from "@/lib/ai/embeddings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** With no site to show. A refusal has it too, beside its error. */
const EMPTY = { configured: false, property: null, pages: 0, chunks: 0, tokens: 0, lastSync: null };

export async function GET(req: NextRequest) {
  const requested = req.nextUrl.searchParams.get("property");
  // A Brain's or an X profile's namespace is not a knowledge base; never let it fall back to the first site.
  if (isNotSiteKb(requested ?? "")) return NextResponse.json({ error: "not_a_knowledge_base" }, { status: 400 });
  const { property, refusal } = await (namesProperty(requested) ? kbToUse(requested) : siteToRead(null));
  if (refusal) return refusal.error === "no_property" ? NextResponse.json(EMPTY) : refuse(refusal, EMPTY);
  const [db, via, stats] = await Promise.all([dbReady(), embeddingSource().catch(() => null), getKbStats(property)]);
  return NextResponse.json({ property, configured: db, semantic: !!via, embeddingsVia: via, ...stats });
}

export async function DELETE(req: NextRequest) {
  const requested = req.nextUrl.searchParams.get("property");
  if (isNotSiteKb(requested ?? "")) return NextResponse.json({ error: "not_a_knowledge_base" }, { status: 400 });
  // Exactly the index named — deleting must never land on the first connected site instead,
  // so a delete that names nothing is refused rather than defaulted. kbToUse refuses it as well:
  // this check is the delete's own, so it can't be undone by a change to that one.
  if (!namesProperty(requested)) return NextResponse.json({ error: "no_property", message: "No site was named." }, { status: 400 });
  const { property, refused } = await kbToUse(requested);
  if (refused) return refused;
  const removed = await clearKnowledgeBase(property);
  // Wiping the index is also forgetting that it was ever synced.
  await forgetKbSync(property);
  return NextResponse.json({ ok: true, removed });
}
