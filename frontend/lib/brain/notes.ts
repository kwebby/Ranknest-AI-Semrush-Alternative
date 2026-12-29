/**
 * Moving the old chat memory into the Brain — once.
 *
 * In older versions AI chat kept its own long-term memory: facts an extra model call pulled out of
 * every turn, stored in `chat_memories` with an embedding (so it only ever worked with an
 * embeddings key). The Brain is the chat's memory now, so each of those facts becomes a
 * "note" in the Brain of the property it was saved under — the display name it was keyed by
 * ("kelmio.example") maps to the same Brain as the site; facts saved with no property go to
 * General. The brain_ingested ledger ("memory:<id>") makes this idempotent; nothing reads
 * `chat_memories` afterwards.
 *
 * Not imported by the Brain core — the chat route and the memory route call it.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { pg } from "@/lib/db/pg";
import { withoutSpend } from "@/lib/ai/no-spend";
import { brainPaused, recordBrainEvent, waitForEmbedRoom } from "./ingest";
import { termEntities } from "./extract";
import { clip } from "./normalize";
import { scopeForLabel } from "./migrate";
import { isIngested } from "./store";

type NotesGlobal = typeof globalThis & { __brainMemoryImport?: Promise<number> };
const g = globalThis as NotesGlobal;

async function importChatMemories(): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  const { rows } = await db
    .query<{ id: string; kind: string | null; content: string; property: string | null; created_at: unknown }>(
      "SELECT id::text AS id, kind, content, property, created_at FROM chat_memories ORDER BY created_at ASC",
    )
    .catch(() => ({ rows: [] as { id: string; kind: string | null; content: string; property: string | null; created_at: unknown }[] }));
  const scopeOf = await scopeForLabel();
  let moved = 0;
  for (const row of rows) {
    const sourceKey = `memory:${row.id}`;
    if (await isIngested(sourceKey)) continue;
    const text = String(row.content ?? "").trim();
    if (!text) continue;
    const scope = scopeOf(row.property);
    const key = createHash("sha1").update(text.toLowerCase().replace(/\s+/g, " ")).digest("hex").slice(0, 16);
    const at = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? "");
    await waitForEmbedRoom();
    const nodeId = await recordBrainEvent({
      sourceKey,
      kind: "note",
      scope,
      runKey: key,
      label: clip(text, 100),
      summary: text,
      href: "/brain",
      meta: { source: "chat-memory", memoryKind: row.kind ?? "fact" },
      entities: termEntities(text, 6),
      at: at || undefined,
    });
    if (nodeId) moved++;
  }
  return moved;
}

/**
 * Run the import once per process; later calls share the first run. Never throws. While the
 * user has paused remembering it does nothing and tries again on a later call — a paused
 * ingest marks events handled, which would drop every old memory for good.
 */
export async function importChatMemoriesOnce(): Promise<number> {
  if (!g.__brainMemoryImport && (await brainPaused())) return 0;
  // Fired by a chat page load or a chat turn: the moved notes are indexed for keyword search only
  // (lib/ai/no-spend), never embedded on the user's key without asking.
  g.__brainMemoryImport ??= withoutSpend(() => importChatMemories()).catch(() => {
    g.__brainMemoryImport = undefined;
    return 0;
  });
  return g.__brainMemoryImport;
}
