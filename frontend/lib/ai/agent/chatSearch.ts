/**
 * Search saved AI chats by their titles AND what was said in them (the AI chat rail's search
 * box, GET /api/ai/chat/search).
 *
 * A chat is one `history` row (tool "chat", query = its stable id, data = { conversation }), so the
 * words live in its messages' `content`. One query: the newest 1,000 chats of the Brain asked for
 * (the history list's own (tool, created_at) / (scope, created_at) indexes keep that a range scan,
 * whatever the table holds), each matched on its title or any message's text with ILIKE, and the
 * first matching message handed back for a snippet. That is cheap at the sizes a user's chat
 * history reaches; a full-text index would need an extension PGlite does not ship.
 *
 * With the database down (rows only in the write buffer) it falls back to the titles the history
 * list has. Read-only.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { listHistory } from "@/lib/history/store";

export interface ChatSearchHit {
  /** The conversation's stable id (what `?c=` and the rail open). */
  id: string;
  title: string;
  /** The Brain it is filed in; "" = General. */
  scope: string;
  createdAt: string;
  /** Where the words were found: its title, or a message (then `snippet` is around them). */
  matched: "title" | "content";
  snippet?: string;
}

/** Chats scanned per search: the newest of the Brain asked for. */
export const SEARCH_SCAN = 1000;
export const SEARCH_LIMIT = 40;

/** `q` as an ILIKE pattern that matches it literally anywhere. */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * ~120 characters from just before the first place `q` occurs in `text`, on one line. A short lead
 * only (16 characters, from a word's start): the rail is narrow and shows two short lines, so the
 * words must come early to be seen.
 */
export function snippetAround(text: string, q: string, width = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at === -1) return flat.slice(0, width);
  let start = Math.max(0, at - 16);
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}

const MESSAGES = "CASE WHEN jsonb_typeof(h.data->'conversation'->'messages') = 'array' THEN h.data->'conversation'->'messages' ELSE '[]'::jsonb END";

/**
 * Chats whose title or messages contain `query` (case-insensitive), newest first. `scope` null =
 * every Brain ("All properties"); a string = that Brain only ("" = General).
 */
export async function searchChats(query: string, opts: { scope: string | null; limit?: number }): Promise<ChatSearchHit[]> {
  const q = query.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!q) return [];
  const limit = Math.min(Math.max(1, opts.limit ?? SEARCH_LIMIT), 100);
  const db = await pg().catch(() => null);
  if (!db) {
    const lower = q.toLowerCase();
    return (await listHistory("chat", SEARCH_SCAN))
      .filter((r) => (opts.scope === null || (r.scope ?? "") === opts.scope) && (r.title ?? "").toLowerCase().includes(lower))
      .slice(0, limit)
      .map((r) => ({ id: r.query, title: r.title || r.query, scope: r.scope ?? "", createdAt: r.createdAt, matched: "title" as const }));
  }
  const { rows } = await db.query<{ query: string; title: string | null; scope: string | null; created_at: Date | string; hit: string | null }>(
    `SELECT t.query, t.title, t.scope, t.created_at, t.hit FROM (
       SELECT h.query, h.title, h.scope, h.created_at,
              (SELECT m->>'content' FROM jsonb_array_elements(${MESSAGES}) AS m
                WHERE m->>'content' ILIKE $1 LIMIT 1) AS hit
         FROM history h
        WHERE h.tool = 'chat' AND ($2::text IS NULL OR COALESCE(h.scope, '') = $2::text)
        ORDER BY h.created_at DESC
        LIMIT ${SEARCH_SCAN}
     ) t
     WHERE COALESCE(t.title, '') ILIKE $1 OR t.hit IS NOT NULL
     ORDER BY t.created_at DESC
     LIMIT $3`,
    [likePattern(q), opts.scope, limit],
  );
  const seen = new Set<string>();
  const hits: ChatSearchHit[] = [];
  for (const r of rows) {
    if (seen.has(r.query)) continue;
    seen.add(r.query);
    const inTitle = (r.title ?? "").toLowerCase().includes(q.toLowerCase());
    hits.push({
      id: r.query,
      title: r.title || r.query,
      scope: r.scope ?? "",
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      matched: inTitle || !r.hit ? "title" : "content",
      ...(r.hit && !inTitle ? { snippet: snippetAround(r.hit, q) } : {}),
    });
  }
  return hits;
}
