/**
 * GET    /api/history/[id] — one saved run, with its full stored payload.
 * DELETE /api/history/[id] — remove it.
 *
 * The list endpoint deliberately omits `data`; this is where the heavy payload is
 * fetched when the user opens a row.
 *
 * Deleting a chat (tool "chat") also stops its run (lib/ai/agent/forget deleteConversation): a run
 * still working would otherwise keep spending and save the chat back. A chat's row id changes on
 * every save its run makes (dedupe is delete + insert), so AI chat's rail also names the chat by
 * its STABLE id, `?conversation=<id>`: a row id that went stale mid-run still deletes the chat.
 * `conversation` is only read when the row id names no row, and only ever deletes a chat.
 */

import { type NextRequest, NextResponse } from "next/server";
import { CONVERSATION_ID_RE } from "@/lib/ai/agent/conversation";
import { deleteConversation } from "@/lib/ai/agent/forget";
import { deleteHistoryEntry, getHistoryEntry } from "@/lib/history/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = await getHistoryEntry(id);
  if (!entry) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(entry);
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = await getHistoryEntry(id).catch(() => null);
  const named = req.nextUrl.searchParams.get("conversation")?.trim() ?? "";
  const conversationId = entry ? (entry.tool === "chat" ? entry.query : null) : CONVERSATION_ID_RE.test(named) ? named : null;
  try {
    if (conversationId) await deleteConversation(conversationId);
    else await deleteHistoryEntry(id, { orThrow: true });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "delete_failed", message: "It couldn't be deleted. Try again." }, { status: 500 });
  }
}
