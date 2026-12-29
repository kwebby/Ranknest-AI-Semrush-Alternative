/**
 * A saved AI chat as Markdown (the chat's menu; lib/ai/agent/export.ts says what goes in it:
 * what the user saw, never the hidden parts of a turn).
 *
 *   GET  /api/ai/chat/export?id=<conversation id>   → the .md file, as a download
 *   POST /api/ai/chat/export { id }                  → { item: { id, seq, title, href } }
 *        filed in the Library of the Brain the chat is filed in (not the header's), origin "chat".
 *
 * `id` is the chat's STABLE id. 404 `not_found` for a chat that was never saved or was deleted.
 * The first read after a restart waits for run recovery, so an export never says "still being
 * written" about a reply the closed app left behind. POST changes the Library, so it takes JSON
 * from this app's own pages only (refuseCrossSite).
 */

import { type NextRequest, NextResponse } from "next/server";
import { ensureRecovered } from "@/lib/ai/agent/recovery";
import { CONVERSATION_ID_RE, loadConversation } from "@/lib/ai/agent/conversation";
import { chatExportName, chatPlace, chatToMarkdown, fileChatExport } from "@/lib/ai/agent/export";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { LibraryError } from "@/lib/library/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

async function chatOf(id: unknown) {
  const value = typeof id === "string" ? id.trim() : "";
  if (!CONVERSATION_ID_RE.test(value)) return null;
  await ensureRecovered();
  return loadConversation(value);
}

const notFound = () => NextResponse.json({ error: "not_found", message: "That chat no longer exists." }, { status: 404, headers: NO_STORE });

export async function GET(req: NextRequest) {
  const saved = await chatOf(req.nextUrl.searchParams.get("id"));
  if (!saved) return notFound();
  const markdown = chatToMarkdown(saved.conversation, { place: chatPlace(saved.conversation, saved.scope) });
  const name = chatExportName(saved.conversation.title || "AI chat");
  return new NextResponse(markdown, {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: { id?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
  }
  const saved = await chatOf(body?.id);
  if (!saved) return notFound();
  try {
    const { registered } = await fileChatExport(saved);
    const item = registered.item;
    return NextResponse.json(
      { item: { id: registered.id, seq: registered.seq, title: item.title, href: `/library/item/${registered.seq ?? registered.id}` }, deduped: registered.deduped },
      { headers: NO_STORE },
    );
  } catch (err) {
    if (err instanceof LibraryError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status ?? 400, headers: NO_STORE });
    console.error("[ai/chat/export] could not file the chat:", (err as Error).message);
    return NextResponse.json({ error: "export_failed", message: "Couldn't save the chat to the Library. Try again." }, { status: 500, headers: NO_STORE });
  }
}
