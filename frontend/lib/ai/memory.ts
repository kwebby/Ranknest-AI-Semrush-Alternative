/**
 * Long-term chat memory — durable facts about the user, recalled by keywords and, with an
 * embeddings key, by meaning too.
 *
 * Stored in the local PGlite database (`chat_memories`). A memory is kept with or
 * without a pgvector embedding: a user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key,
 * and used to pay an extraction call per turn for memories that could not be stored and a recall
 * that answered nothing. Without a vector a memory is found through its generated `fts` column
 * (words ORed, ranked by ts_rank_cd, as lib/kb/retrieve does); with one, both arms run and are
 * fused. Every function degrades to an empty result without a database, because memory is an
 * enhancement: chat must keep working without it.
 *
 * NOTE: AI chat's memory is the Brain (lib/brain/context, lib/brain/notes moves these
 * rows into it), and nothing calls rememberExchange/recallMemories. Kept correct, not wired; the
 * vectors of keyword-only rows are never backfilled, because nothing would read them.
 *
 * Memories are scoped to a user id — there's only ever one local user, hence the
 * LOCAL_USER constant — and optionally to a Search Console property, so
 * facts about one site don't leak into a chat about another. Rows with property NULL
 * are global and always considered.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { embed, embedForIndex, embeddingsConfigured, toVector } from "./embeddings";
import { complete } from "./provider";
import type { MemoryKind } from "./chat";

const MEMORY_KINDS: MemoryKind[] = ["fact", "preference", "goal", "entity", "context"];

/** The app has one user, and the column has this one value. */
const LOCAL_USER = "local";

export interface Memory {
  id: string;
  kind: MemoryKind;
  content: string;
  importance: number;
  property: string | null;
  /** Cosine similarity to the query — only on recall results matched by meaning. */
  similarity?: number;
  createdAt?: string;
}

interface MemoryRow {
  id: string | number;
  kind?: string;
  content: string;
  importance?: number | string | null;
  property?: string | null;
  similarity?: number | string | null;
  created_at?: string | Date | null;
}

function toMemory(row: MemoryRow): Memory {
  return {
    id: String(row.id),
    kind: MEMORY_KINDS.includes(row.kind as MemoryKind) ? (row.kind as MemoryKind) : "fact",
    content: String(row.content),
    importance: Number(row.importance ?? 0.5),
    property: row.property ?? null,
    similarity: row.similarity != null ? Number(row.similarity) : undefined,
    createdAt: row.created_at ? String(row.created_at) : undefined,
  };
}

export interface RecallOptions {
  query: string;
  property?: string | null;
  userId?: string;
  /** How many memories to pull. Default 6. */
  k?: number;
  /** Minimum cosine similarity to keep a hit found by meaning alone. Default 0.3. */
  floor?: number;
}

/** The query's words ORed (as lib/kb/retrieve): a sentence-long question must not AND every word. */
const ANY_WORD = (n: number) => `replace(plainto_tsquery('english', $${n})::text, ' & ', ' | ')::tsquery`;
/** Reciprocal rank fusion constant, as lib/kb/retrieve and lib/brain/search use. */
const RRF_K = 60;

/**
 * The memories most relevant to what the user just asked: by keywords always, and by meaning too
 * when the query can be embedded (a memory kept without a vector is still found by its words).
 * Touching last_used_at is fire-and-forget: a failed bookkeeping update must never lose the
 * recall itself.
 */
export async function recallMemories(opts: RecallOptions): Promise<Memory[]> {
  const db = await pg();
  if (!db || !opts.query.trim()) return [];

  const vector = await embed(opts.query).catch(() => null);

  const userId = opts.userId ?? LOCAL_USER;
  const k = opts.k ?? 6;
  const floor = opts.floor ?? 0.3;

  try {
    const lexical = await db.query<MemoryRow>(
      `WITH q AS (SELECT ${ANY_WORD(1)} AS tsq)
       SELECT id, kind, content, importance, property, created_at
         FROM chat_memories, q
        WHERE user_id = $2 AND (property = $3 OR property IS NULL) AND fts @@ q.tsq
        ORDER BY ts_rank_cd(fts, q.tsq) DESC, importance DESC
        LIMIT $4`,
      [opts.query, userId, opts.property ?? null, k * 2],
    );
    const semantic = vector
      ? await db.query<MemoryRow>(
          `SELECT id, kind, content, importance, property, created_at,
                  1 - (embedding <=> $1::vector) AS similarity
             FROM chat_memories
            WHERE user_id = $2 AND (property = $3 OR property IS NULL) AND embedding IS NOT NULL
            ORDER BY embedding <=> $1::vector
            LIMIT $4`,
          [toVector(vector), userId, opts.property ?? null, k * 2],
        )
      : { rows: [] as MemoryRow[] };

    const byId = new Map<string, { memory: Memory; score: number }>();
    lexical.rows.forEach((row, i) => byId.set(String(row.id), { memory: toMemory(row), score: 1 / (RRF_K + i + 1) }));
    semantic.rows
      .map(toMemory)
      .filter((m) => (m.similarity ?? 0) >= floor)
      .forEach((m, i) => {
        const seen = byId.get(m.id);
        if (seen) {
          seen.score += 1 / (RRF_K + i + 1);
          seen.memory.similarity = m.similarity;
        } else byId.set(m.id, { memory: m, score: 1 / (RRF_K + i + 1) });
      });
    const hits = [...byId.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map((h) => h.memory);
    if (hits.length) {
      await db
        .query("UPDATE chat_memories SET last_used_at = now() WHERE id = ANY($1)", [
          hits.map((m) => m.id),
        ])
        .catch(() => {});
    }
    return hits;
  } catch (err) {
    console.error("[memory] retrieve failed:", (err as Error).message);
    return [];
  }
}

const EXTRACT_PROMPT = `You extract durable, user-specific facts worth remembering across future chat sessions in an SEO/GEO analytics app.
Keep ONLY stable, reusable facts: the user's domains/properties, their competitors, recurring goals, market/locale, and stable preferences (tone, format).
IGNORE one-off questions, transient data values, and anything tied to a single turn.
Return a JSON array (0-5 items) of objects: {"kind": "entity"|"preference"|"goal"|"fact"|"context", "content": "<one standalone sentence>", "importance": 0.0-1.0}.
"content" must read on its own without the conversation. Return [] if nothing is worth remembering. Return ONLY the JSON array.`;

/**
 * Pull the first balanced JSON array out of a model reply. Models wrap arrays in prose
 * or fences often enough that JSON.parse on the whole string is not viable; bracket
 * counting (string-aware, so brackets inside quotes don't confuse it) is.
 */
function extractJsonArray(text: string): unknown[] {
  const start = text.indexOf("[");
  if (start === -1) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as unknown[];
        } catch {
          break;
        }
      }
    }
  }
  return [];
}

export interface RememberInput {
  userText: string;
  assistantText: string;
  property?: string | null;
  conversationId?: string | null;
  userId?: string;
}

/**
 * Whether a memory written now could be stored at all: with an embeddings key it gets a vector;
 * without one only once the migration made the column nullable (lib/db/pg). Read from the
 * schema rather than assumed, because a migration step that failed leaves the column NOT NULL.
 */
async function memoryStorable(db: NonNullable<Awaited<ReturnType<typeof pg>>>): Promise<boolean> {
  if (await embeddingsConfigured().catch(() => false)) return true;
  const { rows } = await db
    .query<{ is_nullable: string }>(
      "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'chat_memories' AND column_name = 'embedding'",
    )
    .catch(() => ({ rows: [] as { is_nullable: string }[] }));
  return rows[0]?.is_nullable === "YES";
}

/** Same words, same spacing and case: a repeat of a fact already kept. */
const normalised = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Distil one exchange into durable memories and store them, with a vector when the key gives one
 * and for keyword recall when not. Repeats are dropped so repeated questions don't accumulate
 * copies of the same fact: the same sentence always, and with a vector also a near-duplicate
 * (cosine similarity > 0.9 against the closest memory in the same scope that has one).
 *
 * The extraction is a model call, so it is not made when its result could not be stored (no
 * database, or no key on a schema that still requires a vector).
 *
 * Called fire-and-forget after a chat turn finishes — it must never throw upward.
 */
export async function rememberExchange(input: RememberInput): Promise<Memory[]> {
  const db = await pg();
  if (!db) return [];
  if (!(await memoryStorable(db))) return [];

  const reply = await complete(
    [
      { role: "system", content: EXTRACT_PROMPT },
      {
        role: "user",
        content: `USER: ${input.userText.slice(0, 2000)}\n\nASSISTANT: ${input.assistantText.slice(0, 4000)}`,
      },
    ],
    { maxTokens: 600, temperature: 0 },
  ).catch(() => null);
  if (!reply) return [];

  const candidates = extractJsonArray(reply)
    .map((item) => item as { kind?: string; content?: unknown; importance?: unknown })
    .filter((item) => item && typeof item.content === "string" && item.content.trim().length > 3)
    .slice(0, 5)
    .map((item) => ({
      kind: MEMORY_KINDS.includes(item.kind as MemoryKind) ? (item.kind as MemoryKind) : "fact",
      content: (item.content as string).trim().slice(0, 400),
      importance: Math.max(0, Math.min(1, Number(item.importance) || 0.5)),
    }));
  if (!candidates.length) return [];

  // Null: kept for keyword recall (no key, the key refused, or unattended).
  const { vectors } = await embedForIndex(candidates.map((c) => c.content));

  const userId = input.userId ?? LOCAL_USER;
  const stored: Memory[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const vector = vectors ? toVector(vectors[i]) : null;
    try {
      const same = await db.query(
        `SELECT 1 FROM chat_memories
          WHERE user_id = $1 AND (property = $2 OR property IS NULL)
            AND lower(regexp_replace(content, '\\s+', ' ', 'g')) = $3
          LIMIT 1`,
        [userId, input.property ?? null, normalised(candidate.content)],
      );
      if (same.rows.length) continue;
      if (vector) {
        const near = await db.query<{ sim: number }>(
          `SELECT 1 - (embedding <=> $1::vector) AS sim
             FROM chat_memories
            WHERE user_id = $2 AND (property = $3 OR property IS NULL) AND embedding IS NOT NULL
            ORDER BY embedding <=> $1::vector LIMIT 1`,
          [vector, userId, input.property ?? null],
        );
        if (near.rows[0] && Number(near.rows[0].sim) > 0.9) continue;
      }

      const inserted = await db.query<MemoryRow>(
        `INSERT INTO chat_memories (user_id, property, kind, content, embedding, source_conversation_id, importance)
         VALUES ($1, $2, $3, $4, $5::vector, $6, $7)
         RETURNING id, kind, content, importance, property, created_at`,
        [
          userId,
          input.property ?? null,
          candidate.kind,
          candidate.content,
          vector,
          input.conversationId ?? null,
          candidate.importance,
        ],
      );
      if (inserted.rows[0]) stored.push(toMemory(inserted.rows[0]));
    } catch (err) {
      console.error("[memory] store failed:", (err as Error).message);
    }
  }
  return stored;
}

/** Everything remembered, most important first — powers the memory manager UI. */
export async function listMemories(userId: string = LOCAL_USER): Promise<Memory[]> {
  const db = await pg();
  if (!db) return [];
  try {
    const { rows } = await db.query<MemoryRow>(
      `SELECT id, kind, content, importance, property, created_at
         FROM chat_memories WHERE user_id = $1
        ORDER BY importance DESC, created_at DESC LIMIT 500`,
      [userId],
    );
    return rows.map(toMemory);
  } catch {
    return [];
  }
}

export async function deleteMemory(id: string, userId: string = LOCAL_USER): Promise<boolean> {
  const db = await pg();
  if (!db) return false;
  try {
    const res = await db.query("DELETE FROM chat_memories WHERE id = $1 AND user_id = $2", [
      id,
      userId,
    ]);
    return (res.rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Wipe all memories for a user; returns how many rows went. */
export async function clearMemories(userId: string = LOCAL_USER): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  try {
    const res = await db.query("DELETE FROM chat_memories WHERE user_id = $1", [userId]);
    return res.rowCount ?? 0;
  } catch {
    return 0;
  }
}
