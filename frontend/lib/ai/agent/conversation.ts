/**
 * The saved conversation, written by the server (it is the only writer).
 *
 * A conversation is one `history` row: tool "chat", query = its STABLE id, data = { conversation },
 * saved with dedupe (delete + insert), so the row id changes on every save and links use the
 * conversation id (GET /api/ai/chat/conversation?id=). The run saves it when it starts (the
 * user's message + an assistant stub marked running), after each step, every few seconds while
 * the answer streams, and at the end — so a reload, a page change or a crash keeps the turn.
 *
 * Saves of one conversation are queued one at a time and coalesced (only the newest snapshot
 * waiting is written): history's dedupe is two statements, and two saves of the same chat
 * interleaving would leave two rows. Every save but the last one of a run is marked `trigger:
 * "auto"`, so the Brain ingests the conversation once per turn, as it did when the browser saved
 * it — not once per step.
 *
 * A chat the user deletes stays deleted. Deleting it while its run worked used to bring it back
 * with the run's next save (and the run kept spending): now a run's saves after its first one
 * write only while the row is still there, and a conversation marked deleted in this process
 * (./forget.ts, or a save that found its row gone) is never written again — until the user sends
 * it a new message, which starts it afresh.
 *
 * Server-only.
 */

import { findHistoryEntry, saveHistory } from "@/lib/history/store";
import type { ChatConversation, ChatUiMessage } from "@/lib/ai/chat";

/**
 * A deep copy that Postgres jsonb accepts: no NUL characters and no lone surrogates (a page title
 * or a model delta can carry either, and one of them fails the whole insert).
 */
export function jsonSafe<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      return v.replace(/\u0000/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = walk(x);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

export interface SavedConversation {
  conversation: ChatConversation;
  /** The Brain it is filed under ("" = General) — pinned by its first save. */
  scope: string;
}

/** A conversation id from a request: what the client generates (uuid) or anything similar. */
export const CONVERSATION_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

export async function loadConversation(id: string): Promise<SavedConversation | null> {
  const entry = await findHistoryEntry("chat", id).catch(() => null);
  const conversation = (entry?.data as { conversation?: ChatConversation } | undefined)?.conversation;
  if (!entry || !conversation?.id || !Array.isArray(conversation.messages)) return null;
  return { conversation, scope: entry.scope ?? "" };
}

/** The title a new conversation gets: its first message's first eight words (as the browser did). */
export function titleFrom(text: string): string {
  return (
    text
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .slice(0, 8)
      .join(" ")
      .slice(0, 80) || "Conversation"
  );
}

/** The history row's subtitle: "3 messages · gpt-5". */
function subtitleOf(conversation: ChatConversation): string {
  const userTurns = conversation.messages.filter((m) => m.role === "user").length;
  // "openai/gpt-5" → "gpt-5": the provider prefix is noise in a list row.
  return `${userTurns} message${userTurns === 1 ? "" : "s"}${conversation.model ? ` · ${conversation.model.split("/").pop()}` : ""}`;
}

type Job = { conversation: ChatConversation; scope: string; final: boolean; mustExist: boolean; done: Array<(ok: boolean) => void> };
type Queue = { running: boolean; next: Job | null };

const KEY = Symbol.for("ranknest.ai.agent.conversationWrites");
const queues = (): Map<string, Queue> => {
  const g = globalThis as { [KEY]?: Map<string, Queue> };
  return (g[KEY] ??= new Map());
};

/* ───────────────────────────── deleted conversations ───────────────────────────── */

const DELETED_KEY = Symbol.for("ranknest.ai.agent.deletedConversations");
const deletedIds = (): Set<string> => {
  const g = globalThis as { [DELETED_KEY]?: Set<string> };
  return (g[DELETED_KEY] ??= new Set());
};

/** The user deleted this chat: no save of it is written from now on (queued ones included). */
export function markConversationDeleted(id: string): void {
  const ids = deletedIds();
  ids.add(id);
  // Bounded: ids are uuids, and a process deletes few chats.
  if (ids.size > 5000) ids.delete(ids.values().next().value as string);
}

/** The user wrote to this conversation again: it may be saved (as a new chat) again. */
export function reviveConversation(id: string): void {
  deletedIds().delete(id);
}

export const isConversationDeleted = (id: string): boolean => deletedIds().has(id);

async function write(job: Job): Promise<boolean> {
  const { conversation, scope, final } = job;
  if (isConversationDeleted(conversation.id)) return false;
  if (job.mustExist) {
    // The run wrote this row before; if it is gone now, the user deleted the chat. One lookup
    // per save, right before the write, so the window for a delete to slip through is a moment.
    const row = await findHistoryEntry("chat", conversation.id).catch(() => undefined);
    if (row === null) {
      markConversationDeleted(conversation.id);
      return false;
    }
  }
  try {
    await saveHistory({
      tool: "chat",
      query: conversation.id,
      title: conversation.title?.slice(0, 120) || conversation.messages[0]?.content.slice(0, 120) || "Conversation",
      subtitle: subtitleOf(conversation),
      data: { conversation },
      dedupe: true,
      scope,
      // Saves in the middle of a run are the same turn growing: the Brain takes the last one.
      ...(final ? {} : { trigger: "auto" as const }),
    });
    return true;
  } catch (err) {
    console.error("[ai/runs] could not save the conversation:", (err as Error).message);
    return false;
  }
}

async function drain(id: string, q: Queue): Promise<void> {
  q.running = true;
  try {
    while (q.next) {
      const job = q.next;
      q.next = null;
      const ok = await write(job);
      for (const done of job.done) done(ok);
    }
  } finally {
    q.running = false;
    if (!q.next) queues().delete(id);
  }
}

/**
 * Save a snapshot of the conversation. Resolves when it (or a newer snapshot that replaced it in
 * the queue) is written; true when that write succeeded. Never throws. `mustExist`: write only if
 * the row is still there (a run's saves after its first) — false back, and the conversation
 * marked deleted, when it is not.
 */
export function saveConversation(
  conversation: ChatConversation,
  scope: string,
  opts: { final?: boolean; mustExist?: boolean } = {},
): Promise<boolean> {
  if (isConversationDeleted(conversation.id)) return Promise.resolve(false);
  const map = queues();
  let q = map.get(conversation.id);
  if (!q) {
    q = { running: false, next: null };
    map.set(conversation.id, q);
  }
  return new Promise<boolean>((resolve) => {
    const prev = q!.next;
    // The newer snapshot wins; a final save stays final even when a later snapshot coalesces it.
    q!.next = {
      conversation: jsonSafe(conversation),
      scope,
      final: !!opts.final || !!prev?.final,
      mustExist: !!opts.mustExist || !!prev?.mustExist,
      done: [...(prev?.done ?? []), resolve],
    };
    if (!q!.running) void drain(conversation.id, q!);
  });
}

/** Wait until every queued save of this conversation is written (tests, shutdown paths). */
export async function conversationSaved(id: string): Promise<void> {
  for (let i = 0; i < 200 && queues().has(id); i++) await new Promise((r) => setTimeout(r, 10));
}

/**
 * Put `message` in place of the message with the same id, or append it. Earlier messages are
 * never touched — the run only ever writes its own two.
 */
export function upsertMessage(messages: ChatUiMessage[], message: ChatUiMessage): ChatUiMessage[] {
  const i = messages.findIndex((m) => m.id === message.id);
  if (i === -1) return [...messages, message];
  const out = messages.slice();
  out[i] = message;
  return out;
}
