/**
 * POST /api/ai/chat/save — persist a conversation into run history under tool "chat".
 *
 * Kept for compatibility: the server now saves every conversation a run writes
 * (lib/ai/agent/runs.ts — "the server is the single writer"), so this is for renames and for
 * clients that still save their own threads. Two rules keep it from undoing the server's work:
 *  - while a run is working on the conversation, a save is refused (409 run_active) — the run's
 *    next save would overwrite it anyway, or it would overwrite the run's;
 *  - messages the server wrote (they carry a `runId`) win over the client's copy of them, and are
 *    never dropped: a client holding an older copy can rename the chat or add its own messages,
 *    not roll back a turn.
 *
 * `dedupe: true` and the conversation id as the history `query` keep one row per conversation:
 * each save replaces the previous snapshot of the same chat.
 *
 * A conversation belongs to ONE Brain for its whole life — the property it was first saved
 * under. Switching property mid-chat does not move it (or split it into two nodes).
 */

import { type NextRequest, NextResponse } from "next/server";
import { findHistoryEntry, saveHistory } from "@/lib/history/store";
import { brainScopeOf } from "@/lib/brain/scope";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { liveRunFor } from "@/lib/ai/agent/live";
import type { ChatConversation, ChatUiMessage } from "@/lib/ai/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The client's messages merged into the saved ones; the server's own turns are kept as saved. */
function mergeMessages(saved: ChatUiMessage[], incoming: ChatUiMessage[]): ChatUiMessage[] {
  if (!saved.some((m) => m.runId)) return incoming;
  const byId = new Map(saved.map((m) => [m.id, m]));
  const out: ChatUiMessage[] = [];
  const used = new Set<string>();
  for (const m of incoming) {
    const mine = byId.get(m.id);
    out.push(mine?.runId ? mine : m);
    used.add(m.id);
  }
  // A server turn the client never had (it saved from an older copy) stays, in its place.
  for (let i = 0; i < saved.length; i++) {
    const m = saved[i];
    if (used.has(m.id) || !m.runId) continue;
    const prevId = i > 0 ? saved[i - 1].id : null;
    const at = prevId ? out.findIndex((x) => x.id === prevId) : -1;
    out.splice(at + 1, 0, m);
    used.add(m.id);
  }
  return out;
}

export async function POST(req: NextRequest) {
  // Overwrites a saved conversation, so only this app's own pages may send it.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: { conversation?: ChatConversation; siteUrl?: string | null } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const conversation = body.conversation;
  if (!conversation?.id || !Array.isArray(conversation.messages) || !conversation.messages.length) {
    return NextResponse.json({ error: "empty_conversation" }, { status: 400 });
  }

  if (liveRunFor(conversation.id)) {
    return NextResponse.json(
      { error: "run_active", message: "AI chat is still working on this conversation; it saves it itself." },
      { status: 409 },
    );
  }

  const existing = await findHistoryEntry("chat", conversation.id).catch(() => null);
  const scope = existing ? (existing.scope ?? "") : brainScopeOf(body.siteUrl ?? conversation.property ?? null);
  const savedConversation = (existing?.data as { conversation?: ChatConversation } | undefined)?.conversation;
  // The property it is about stays the one it started with, whatever the header says now.
  const firstProperty = savedConversation?.property;
  if (existing && firstProperty !== undefined) conversation.property = firstProperty;
  if (Array.isArray(savedConversation?.messages)) {
    conversation.messages = mergeMessages(savedConversation.messages, conversation.messages);
  }
  const userTurns = conversation.messages.filter((m) => m.role === "user").length;

  try {
    const id = await saveHistory({
      tool: "chat",
      query: conversation.id,
      title:
        conversation.title?.slice(0, 120) ||
        conversation.messages[0]?.content.slice(0, 120) ||
        "Conversation",
      subtitle: `${userTurns} message${userTurns === 1 ? "" : "s"}${
        // "openai/gpt-5" → "gpt-5": the provider prefix is noise in a list row.
        conversation.model ? ` · ${conversation.model.split("/").pop()}` : ""
      }`,
      data: { conversation },
      dedupe: true,
      scope,
    });
    return NextResponse.json({ id });
  } catch (err) {
    return NextResponse.json(
      { error: "save_failed", message: (err as Error).message },
      { status: 500 },
    );
  }
}
