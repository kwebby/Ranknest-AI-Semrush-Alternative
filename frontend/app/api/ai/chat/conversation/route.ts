/**
 * GET /api/ai/chat/conversation?id=<conversation id> → { conversation }
 *
 * A chat by its STABLE id — the `conversation.id` useAiChat keeps for the life of a chat and
 * saves under as the history `query`. The history row's own id changes on every save (save
 * dedupes by delete-then-insert), so it cannot be linked to; this is what "Open in AI Chat"
 * (`/ai/chat?c=<id>`) and the mini chat's catch-up read. 404 `not_found` when it was never
 * saved or was deleted.
 *
 * The first read after a restart waits for run recovery (lib/ai/agent/recovery): a reply the
 * closed app was still writing is saved as `running`, and until recovery marks it interrupted a
 * chat opened first thing after a relaunch showed it working forever.
 */

import { type NextRequest, NextResponse } from "next/server";
import { ensureRecovered } from "@/lib/ai/agent/recovery";
import { findHistoryEntry } from "@/lib/history/store";
import type { ChatConversation } from "@/lib/ai/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")?.trim() ?? "";
  if (!id || id.length > 200) return NextResponse.json({ error: "no_id" }, { status: 400 });
  // Once per process, and it never throws (it logs).
  await ensureRecovered();
  const entry = await findHistoryEntry("chat", id).catch(() => null);
  const conversation = (entry?.data as { conversation?: ChatConversation } | undefined)?.conversation;
  if (!conversation?.id || !Array.isArray(conversation.messages)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ conversation });
}
