/**
 * Deleting chats, as far as runs are concerned — for the history routes, without loading the tool
 * loop (the same light footing as ./live.ts and ./recovery.ts).
 *
 * Deleting a chat used to leave its runs behind: a run still working kept spending and saved the
 * conversation back, and chat_runs kept every run's step labels and details (queries, domains,
 * URLs), confirm text and event log — replayable by id, listed by GET /api/ai/runs?conversationId=
 * and carried into backups — after "clear chat history" had made the Brain forget the chats.
 *
 *   forgetConversation(id)   the chat with this STABLE conversation id was deleted: its live run is
 *                            stopped, no save of it is written again, its chat_runs rows go, and
 *                            so do the files attached in it.
 *   forgetAllConversations() every chat was deleted ("clear chat history").
 *   deleteConversation(id)   forgetConversation, then the chat's history row(s) deleted: what
 *                            DELETE /api/history/[id] does for a chat .
 *
 * Call them before or after deleting the history row; the order does not matter. A run whose
 * row disappears without either (an older route) still notices on its next save (./conversation.ts)
 * and stops, and the next launch prunes the rows of chats that no longer exist (./recovery.ts).
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { deleteHistoryEntry, findHistoryEntry } from "@/lib/history/store";
import { conversationSaved, markConversationDeleted } from "./conversation";
import { runsSlot } from "./live";
import { removeAllChatUploads, removeChatUploads } from "@/lib/ai/attachments/store";

/** Stop every live run writing this conversation (they then find it deleted and save nothing). */
function stopRunsOf(match: (conversationId: string) => boolean): string[] {
  const stopped: string[] = [];
  for (const run of runsSlot().runs.values()) {
    if (!run.persist || run.closed || !match(run.conversationId)) continue;
    markConversationDeleted(run.conversationId);
    run.controller?.abort();
    stopped.push(run.id);
  }
  return stopped;
}

export async function forgetConversation(conversationId: string): Promise<void> {
  if (!conversationId) return;
  markConversationDeleted(conversationId);
  stopRunsOf((id) => id === conversationId);
  const db = await pg().catch(() => null);
  await db
    ?.query("DELETE FROM chat_runs WHERE conversation_id = $1", [conversationId])
    .catch((err) => console.error("[ai/runs] could not forget the chat's runs:", (err as Error).message));
  // The files attached in it go with it (lib/ai/attachments/store.ts).
  await removeChatUploads(conversationId);
}

/**
 * Delete one chat for good, by its STABLE id (AI chat's rail, DELETE /api/history/[id]): its run is
 * stopped first, then its history row goes — every copy: a save already under way when the run
 * stopped finishes before the rows are read, so it cannot bring the chat back. The Brain forgets
 * the chat with each row (deleteHistoryEntry). Returns how many rows went.
 */
export async function deleteConversation(conversationId: string): Promise<number> {
  if (!conversationId) return 0;
  await forgetConversation(conversationId);
  await conversationSaved(conversationId);
  let removed = 0;
  // dedupe keeps one row per chat; a few passes cover a save that slipped in between.
  for (let i = 0; i < 5; i++) {
    const entry = await findHistoryEntry("chat", conversationId).catch(() => null);
    if (!entry) break;
    await deleteHistoryEntry(entry.id, { orThrow: true });
    removed++;
  }
  return removed;
}

export async function forgetAllConversations(): Promise<void> {
  const writing = new Set([...runsSlot().runs.values()].filter((r) => r.persist && !r.closed).map((r) => r.conversationId));
  stopRunsOf(() => true);
  // A save already under way finishes before the caller clears the rows, so it cannot bring a chat back.
  for (const id of writing) await conversationSaved(id);
  const db = await pg().catch(() => null);
  await db?.query("DELETE FROM chat_runs").catch((err) => console.error("[ai/runs] could not forget the runs:", (err as Error).message));
  await removeAllChatUploads();
}
