/**
 * Postgres persistence for the Knowledge Base (tables `kb_pages` / `kb_chunks`,
 * created by the schema bootstrap in lib/db/pg).
 *
 * Every function degrades to an empty/zero result when pg() returns null:
 * PGlite can fail to open (locked data dir, unsupported CPU) and the
 * rest of the product must keep working without the KB rather than 500.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { toVector } from "@/lib/ai/embeddings";
import type {
  KbKnownPage,
  KbPageSummary,
  KbPageUpsert,
  KbPropertyStats,
  KbStats,
} from "./types";

const EMPTY_STATS: KbStats = { pages: 0, chunks: 0, tokens: 0, lastSync: null };

/** Timestamps come back as Date from node-postgres and as string from PGlite. */
type Timestamp = string | Date | null;

interface KnownPageRow {
  id: string | number;
  url: string;
  content_hash: string | null;
  lastmod: Timestamp;
}

interface PageCountRow {
  n: number;
  last: Timestamp;
}

interface ChunkCountRow {
  n: number;
  tok: number;
}

interface PropertyStatsRow {
  property: string;
  pages: number;
  chunks: number;
  tokens: number;
  last: Timestamp;
}

interface PageSummaryRow {
  url: string;
  title: string | null;
  chunk_count: number | null;
  word_count: number | null;
  token_count: number | null;
  fetched_at: Timestamp;
}

/**
 * The already-indexed pages for a property, keyed by URL. The sync loop diffs
 * against this to decide fetch vs. skip, so we only select the columns it needs.
 */
export async function getKnownPages(property: string): Promise<Map<string, KbKnownPage>> {
  const db = await pg();
  const out = new Map<string, KbKnownPage>();
  if (!db) return out;
  const { rows } = await db.query<KnownPageRow>(
    "SELECT id, url, content_hash, lastmod FROM kb_pages WHERE property=$1 AND deleted_at IS NULL",
    [property],
  );
  for (const row of rows) {
    out.set(row.url, {
      id: String(row.id),
      url: row.url,
      contentHash: row.content_hash,
      lastmod: row.lastmod ? new Date(row.lastmod).getTime() : null,
    });
  }
  return out;
}

/**
 * Replace a page and all of its chunks atomically. Chunks are deleted and
 * re-inserted rather than diffed — chunk boundaries move whenever the copy
 * changes, so there is nothing stable to match on.
 */
export async function upsertPage(page: KbPageUpsert): Promise<void> {
  const db = await pg();
  if (!db) return;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const lastmod = page.lastmod ? new Date(page.lastmod).toISOString() : null;
    const { rows } = await client.query<{ id: string | number }>(
      `INSERT INTO kb_pages (property,url,title,content_hash,lastmod,etag,status,token_count,word_count,chunk_count,deleted_at,fetched_at,updated_at,source_kind,source_ref,derivation)
       VALUES ($1,$2,$3,$4,$5,$6,'ok',$7,$8,$9,NULL,now(),now(),$10,$11,$12::jsonb)
       ON CONFLICT (property,url) DO UPDATE SET
         title=EXCLUDED.title, content_hash=EXCLUDED.content_hash, lastmod=EXCLUDED.lastmod, etag=EXCLUDED.etag,
         status='ok', token_count=EXCLUDED.token_count, word_count=EXCLUDED.word_count, chunk_count=EXCLUDED.chunk_count,
         deleted_at=NULL, fetched_at=now(), updated_at=now(),
         source_kind=EXCLUDED.source_kind, source_ref=EXCLUDED.source_ref, derivation=EXCLUDED.derivation
       RETURNING id`,
      [
        page.property,
        page.url,
        page.title,
        page.contentHash,
        lastmod,
        page.etag,
        page.tokenCount,
        page.wordCount,
        page.chunks.length,
        page.sourceKind ?? "url",
        page.sourceRef ?? null,
        page.derivation ? JSON.stringify(page.derivation) : null,
      ],
    );
    const pageId = rows[0].id;
    await client.query("DELETE FROM kb_chunks WHERE page_id=$1", [pageId]);
    for (const chunk of page.chunks) {
      await client.query(
        `INSERT INTO kb_chunks (page_id,property,url,heading_path,chunk_index,content,token_count,embedding,source_kind)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::vector,$9)`,
        [
          pageId,
          page.property,
          page.url,
          chunk.headingPath,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          // No vector (no embeddings key): kept for keyword search; a later sync can backfill it.
          chunk.embedding ? toVector(chunk.embedding) : null,
          page.sourceKind ?? "url",
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Up to `limit` chunks of a property kept without a vector, for the backfill (lib/kb/sync). */
export async function listUnembeddedChunks(
  property: string,
  limit: number,
): Promise<{ id: string; headingPath: string; content: string }[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db
    .query<{ id: string | number; heading_path: string | null; content: string }>(
      "SELECT id, heading_path, content FROM kb_chunks WHERE property=$1 AND embedding IS NULL ORDER BY page_id, chunk_index LIMIT $2",
      [property, limit],
    )
    .catch(() => ({ rows: [] as { id: string | number; heading_path: string | null; content: string }[] }));
  return rows.map((r) => ({ id: String(r.id), headingPath: r.heading_path ?? "", content: r.content }));
}

/** Give one chunk its vector (only while it still has none: a re-sync may have replaced it meanwhile). */
export async function setChunkEmbedding(id: string, embedding: number[]): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("UPDATE kb_chunks SET embedding=$2::vector WHERE id=$1 AND embedding IS NULL", [id, toVector(embedding)]);
}

/**
 * Mark a page as seen this run without touching its content — used when the hash
 * or lastmod proves nothing changed, so the row doesn't look stale/removed.
 */
export async function touchPage(property: string, url: string, lastmod: number | null): Promise<void> {
  const db = await pg();
  if (!db) return;
  const stamp = lastmod ? new Date(lastmod).toISOString() : null;
  await db
    .query(
      "UPDATE kb_pages SET lastmod=COALESCE($3,lastmod), fetched_at=now() WHERE property=$1 AND url=$2",
      [property, url, stamp],
    )
    .catch(() => {});
}

/**
 * Drop every page of a property that wasn't seen in this crawl. Guarded on a
 * non-empty keep list: an empty crawl must never wipe the index.
 */
export async function deleteMissingPages(property: string, keepUrls: string[]): Promise<number> {
  const db = await pg();
  if (!db || !keepUrls.length) return 0;
  const res = await db
    .query("DELETE FROM kb_pages WHERE property=$1 AND NOT (url = ANY($2))", [property, keepUrls])
    .catch(() => null);
  return res?.rowCount ?? 0;
}

export async function getKbStats(property: string): Promise<KbStats> {
  const db = await pg();
  if (!db) return { ...EMPTY_STATS };
  try {
    const pages = await db.query<PageCountRow>(
      "SELECT count(*)::int AS n, max(updated_at) AS last FROM kb_pages WHERE property=$1 AND deleted_at IS NULL",
      [property],
    );
    const chunks = await db.query<ChunkCountRow & { bare: number }>(
      "SELECT count(*)::int AS n, coalesce(sum(token_count),0)::int AS tok, count(*) FILTER (WHERE embedding IS NULL)::int AS bare FROM kb_chunks WHERE property=$1",
      [property],
    );
    return {
      pages: pages.rows[0].n,
      chunks: chunks.rows[0].n,
      tokens: chunks.rows[0].tok,
      lastSync: pages.rows[0].last ? new Date(pages.rows[0].last).toISOString() : null,
      unembedded: chunks.rows[0].bare ?? 0,
    };
  } catch {
    return { ...EMPTY_STATS };
  }
}

/** Every property that has anything indexed, most recently synced first. */
export async function listKbProperties(): Promise<KbPropertyStats[]> {
  const db = await pg();
  if (!db) return [];
  try {
    const { rows } = await db.query<PropertyStatsRow>(`
      SELECT property,
             count(*)::int AS pages,
             coalesce(sum(chunk_count),0)::int AS chunks,
             coalesce(sum(token_count),0)::int AS tokens,
             max(updated_at) AS last
      FROM kb_pages WHERE deleted_at IS NULL
      GROUP BY property
      ORDER BY max(updated_at) DESC`);
    return rows.map((row) => ({
      property: row.property,
      pages: row.pages,
      chunks: row.chunks,
      tokens: row.tokens,
      lastSync: row.last ? new Date(row.last).toISOString() : null,
    }));
  } catch {
    return [];
  }
}

export async function listKbPages(property: string, limit = 1000): Promise<KbPageSummary[]> {
  const db = await pg();
  if (!db) return [];
  try {
    const { rows } = await db.query<PageSummaryRow>(
      `SELECT url, title, chunk_count, word_count, token_count, fetched_at
         FROM kb_pages WHERE property=$1 AND deleted_at IS NULL
        ORDER BY fetched_at DESC LIMIT $2`,
      [property, limit],
    );
    return rows.map((row) => ({
      url: row.url,
      title: row.title ?? null,
      chunkCount: row.chunk_count ?? 0,
      wordCount: row.word_count ?? 0,
      tokenCount: row.token_count ?? 0,
      fetchedAt: row.fetched_at ? new Date(row.fetched_at).toISOString() : "",
    }));
  } catch {
    return [];
  }
}

/** Wipe a property's index. Chunks go with it via ON DELETE CASCADE. */
export async function clearKnowledgeBase(property: string): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  const res = await db.query("DELETE FROM kb_pages WHERE property=$1", [property]).catch(() => null);
  return res?.rowCount ?? 0;
}

/**
 * Mark sources as consumed so they are not used to write the same post twice.
 *
 * Called after a draft is written from retrieved material. Voice retrieval ignores this flag —
 * style does not get used up — but material retrieval skips these, which is what stops
 * "generate from your index" returning the same chunks forever.
 */
export async function markSourcesUsed(property: string, urls: string[]): Promise<number> {
  const db = await pg();
  if (!db || !urls.length) return 0;
  const { rows } = await db.query<{ n: string | number }>(
    `UPDATE kb_pages
        SET used_at = now(), use_count = use_count + 1
      WHERE property = $1 AND url = ANY($2::text[])
      RETURNING 1 AS n`,
    [property, urls],
  );
  return rows.length;
}

/** Put material back in circulation — the counterpart to markSourcesUsed. */
export async function resetSourcesUsed(property: string, urls?: string[]): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  const { rows } = urls?.length
    ? await db.query<{ n: number }>(
        "UPDATE kb_pages SET used_at=NULL WHERE property=$1 AND url = ANY($2::text[]) RETURNING 1 AS n",
        [property, urls],
      )
    : await db.query<{ n: number }>(
        "UPDATE kb_pages SET used_at=NULL WHERE property=$1 AND used_at IS NOT NULL RETURNING 1 AS n",
        [property],
      );
  return rows.length;
}

/**
 * A searchable, paginated page of indexed sources, with the X Master columns.
 *
 * Deliberately additive rather than a change to `listKbPages`: that function is used by the
 * site KB and by the sync loop, and widening its shape to serve one UI would put the whole
 * existing index at risk for a listing screen.
 *
 * Search is a plain ILIKE over title and url rather than the vector index — this answers "where
 * did that PDF go", which is a lookup, not a semantic question.
 */
export interface KbSourceRow {
  url: string;
  title: string | null;
  sourceKind: string;
  chunkCount: number;
  wordCount: number;
  tokenCount: number;
  fetchedAt: string;
  usedAt: string | null;
  useCount: number;
  derivation: Record<string, unknown> | null;
}

/**
 * The orders the brain list can be sorted in. Column names cannot be bound as query parameters, so
 * a sort the caller asks for is looked up here and anything else falls back to newest first; the
 * request's own text never reaches the SQL.
 */
const KB_SOURCE_ORDER: Record<string, string> = {
  source: "lower(coalesce(nullif(title, ''), url))",
  kind: "source_kind",
  chunks: "chunk_count",
  words: "word_count",
  indexed: "fetched_at",
  used: "used_at",
};

export async function listKbSources(
  property: string,
  opts: { search?: string; kind?: string; limit?: number; offset?: number; sort?: string; dir?: string } = {},
): Promise<{ rows: KbSourceRow[]; total: number; kinds: { kind: string; n: number }[] }> {
  const db = await pg();
  if (!db) return { rows: [], total: 0, kinds: [] };

  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const search = (opts.search ?? "").trim();

  const where: string[] = ["property = $1", "deleted_at IS NULL"];
  const args: unknown[] = [property];
  if (search) {
    args.push(`%${search}%`);
    where.push(`(coalesce(title,'') ILIKE $${args.length} OR url ILIKE $${args.length})`);
  }
  if (opts.kind) {
    args.push(opts.kind);
    where.push(`source_kind = $${args.length}`);
  }
  const clause = where.join(" AND ");

  try {
    const [{ rows: countRows }, { rows: kindRows }] = await Promise.all([
      db.query<{ n: string | number }>(`SELECT count(*)::int AS n FROM kb_pages WHERE ${clause}`, args),
      // Facet counts ignore the kind filter so the tabs do not vanish once one is selected.
      db.query<{ source_kind: string; n: string | number }>(
        `SELECT source_kind, count(*)::int AS n FROM kb_pages
          WHERE property = $1 AND deleted_at IS NULL
          GROUP BY source_kind ORDER BY n DESC`,
        [property],
      ),
    ]);

    // Never-used sources (used_at NULL) go last either way, as the table's empty cells do; url
    // breaks ties so a row cannot appear on two pages.
    const sortExpr = opts.sort && Object.hasOwn(KB_SOURCE_ORDER, opts.sort) ? KB_SOURCE_ORDER[opts.sort] : null;
    const order = sortExpr
      ? `${sortExpr} ${opts.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, fetched_at DESC, url ASC`
      : "fetched_at DESC, url ASC";
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT url, title, source_kind, chunk_count, word_count, token_count,
              fetched_at, used_at, use_count, derivation
         FROM kb_pages WHERE ${clause}
        ORDER BY ${order}
        LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, limit, offset],
    );

    return {
      total: Number(countRows[0]?.n ?? 0),
      kinds: kindRows.map((k) => ({ kind: String(k.source_kind ?? "url"), n: Number(k.n ?? 0) })),
      rows: rows.map((r) => ({
        url: String(r.url),
        title: (r.title as string) ?? null,
        sourceKind: String(r.source_kind ?? "url"),
        chunkCount: Number(r.chunk_count ?? 0),
        wordCount: Number(r.word_count ?? 0),
        tokenCount: Number(r.token_count ?? 0),
        fetchedAt: r.fetched_at ? new Date(r.fetched_at as string).toISOString() : "",
        usedAt: r.used_at ? new Date(r.used_at as string).toISOString() : null,
        useCount: Number(r.use_count ?? 0),
        derivation: (r.derivation as Record<string, unknown>) ?? null,
      })),
    };
  } catch {
    // A listing screen must never take down the page it lives on.
    return { rows: [], total: 0, kinds: [] };
  }
}
