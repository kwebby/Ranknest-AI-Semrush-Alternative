/**
 * The first use of the run registry in a process: runs the last process left `running` or
 * `waiting` (the app quit, crashed, or was updated mid-turn) are marked `interrupted` — a terminal
 * event appended to their stored log — and their conversation's assistant stub says so, its text
 * and steps kept, running steps closed.
 *
 * Kept apart from ./runs.ts so a route that only reads a saved conversation can run it without
 * loading the tool loop: until it has run, a reply the closed app was writing still reads
 * `running` in the saved conversation, and a surface that opens that chat first would show it
 * working forever. `await ensureRecovered()` before reading is enough; it runs once per process.
 *
 * It also keeps chat_runs from growing for ever: finished runs older than RUN_RETENTION_DAYS go
 * (the turn itself is in the saved conversation; only the replay goes with them), and so do the
 * finished runs of chats that no longer exist — deleted one by one, or by "clear chat history" —
 * whose step lines (queries, domains, URLs) and confirm text would otherwise outlive the chat.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { ChatUiMessage } from "@/lib/ai/chat";
import { isTerminalRun, type RunEvent } from "./protocol";
import { loadConversation, saveConversation } from "./conversation";
import { runsSlot } from "./live";

/** How far past the stored last_seq the `interrupted` event written on recovery lands. */
export const RECOVERY_SEQ_GAP = 1000;

/** Finished runs are replayable this long; the conversation keeps the turn for good. */
export const RUN_RETENTION_DAYS = 30;

const FINISHED = "('done', 'error', 'cancelled', 'interrupted')";

export function ensureRecovered(): Promise<void> {
  const s = runsSlot();
  s.recovered ??= recover().catch((err) => console.error("[ai/runs] recovery failed:", (err as Error).message));
  return s.recovered;
}

async function recover(): Promise<void> {
  const db = await pg();
  if (!db) return;
  const { rows } = await db.query<{ id: string; conversation_id: string; events: unknown; last_seq: number }>(
    "SELECT id, conversation_id, events, last_seq FROM chat_runs WHERE status IN ('running', 'waiting')",
  );
  for (const row of rows) {
    if (runsSlot().runs.has(row.id)) continue; // alive in this process (a dev reload kept globalThis)
    const at = new Date().toISOString();
    const events = Array.isArray(row.events) ? (row.events as RunEvent[]) : [];
    // last_seq is mirrored at most once a second, so a client may have seen a few seqs past it;
    // the gap keeps the terminal event after anything it can have.
    const seq = (Number(row.last_seq) || 0) + RECOVERY_SEQ_GAP;
    const terminal: RunEvent = { type: "run", status: "interrupted", conversationId: row.conversation_id, seq, at };
    await db
      .query(
        "UPDATE chat_runs SET status='interrupted', events=$2::jsonb, last_seq=$3, updated_at=now() WHERE id=$1 AND status IN ('running', 'waiting')",
        [row.id, JSON.stringify([...events, terminal]), seq],
      )
      .catch(() => undefined);
    await fixInterruptedConversation(row.conversation_id, row.id, at).catch(() => undefined);
  }
  await pruneRuns(db).catch((err) => console.error("[ai/runs] could not prune old runs:", (err as Error).message));
}

/** Old finished runs, and finished runs whose chat is gone. Never a run that may still be working. */
async function pruneRuns(db: NonNullable<Awaited<ReturnType<typeof pg>>>): Promise<void> {
  await db.query(
    `DELETE FROM chat_runs WHERE status IN ${FINISHED} AND updated_at < now() - make_interval(days => $1::int)`,
    [RUN_RETENTION_DAYS],
  );
  await db.query(
    `DELETE FROM chat_runs r WHERE r.status IN ${FINISHED}
       AND NOT EXISTS (SELECT 1 FROM history h WHERE h.tool = 'chat' AND h.query = r.conversation_id)`,
  );
}

async function fixInterruptedConversation(conversationId: string, runId: string, at: string): Promise<void> {
  const saved = await loadConversation(conversationId);
  if (!saved) return;
  const i = saved.conversation.messages.findIndex((m) => m.runId === runId);
  if (i === -1) return;
  const msg = saved.conversation.messages[i];
  if (msg.runStatus && isTerminalRun(msg.runStatus)) return;
  const fixed: ChatUiMessage = {
    ...msg,
    runStatus: "interrupted",
    steps: (msg.steps ?? []).map((s) => (s.status === "running" ? { ...s, status: "error" as const, detail: s.detail ?? "The app was closed", endedAt: at } : s)),
    // A question the closed app was still waiting on was never answered: nothing was spent.
    ...(msg.confirms ? { confirms: msg.confirms.map((c) => (c.approved === null ? { ...c, approved: false } : c)) } : {}),
    // A choice card it was waiting on was never answered either: nothing was chosen (null), and
    // with the turn now interrupted the surfaces read it as settled, so it is never shown to answer.
    ...(msg.choices ? { choices: msg.choices.map((c) => ({ ...c, values: c.values ?? null })) } : {}),
  };
  const messages = saved.conversation.messages.slice();
  messages[i] = fixed;
  await saveConversation({ ...saved.conversation, messages, updatedAt: at }, saved.scope, { final: true });
}
