/**
 * Hybrid retrieval over kb_chunks: dense (pgvector cosine) fused with lexical
 * (Postgres FTS) via Reciprocal Rank Fusion, `1/(50 + rank)` from each list.
 * RRF beats score-blending here because the two scales aren't comparable and it
 * needs no per-query tuning.
 *
 * The vector side casts to `halfvec` so it can use the halfvec HNSW index built in
 * lib/db/pg; the cosine similarity itself is still computed on the full-precision
 * vector so the `floor` cutoff stays meaningful. If that whole query fails (older
 * pgvector without halfvec, missing fts column) we retry with a plain vector-only
 * search, and only then give up.
 *
 * Keyword-only: a user on a ChatGPT or Claude plan has no OpenAI/OpenRouter key, so
 * neither the query nor their pages have vectors (lib/kb/sync keeps the pages without one). The
 * search then runs the lexical half alone instead of answering nothing — and in a mixed index
 * (a key added later, the backfill not run yet) the chunks without a vector are still found by
 * the lexical half while the semantic half reads only the ones that have one.
 *
 * The lexical half ORs the query's words and ranks by cover density (ts_rank_cd), so a chunk with
 * more of them, closer together, comes first. It used websearch_to_tsquery, which ANDs every word:
 * a paragraph-long query (the auto-linker's, Flow research's) matched no other chunk at all, so
 * "hybrid" was semantic-only for exactly the queries keyword search has to carry alone. websearch
 * syntax ("quoted phrase", -word) is opt-in (KbSearchOptions.websearch): only the user's own
 * search box sets it. Machine queries are paragraphs, and a paragraph with a straight quote, a
 * "-5%" or an "->" in it went through websearch_to_tsquery's AND and matched nothing (V2b). A long
 * query is cut to its QUERY_TERMS most distinctive words first: ORing a whole article's worth of
 * words cost seconds on a large index and ranked no better.
 *
 * The text-search configuration stays 'english', the one the generated `fts` column is built
 * with: query and index must use the same one, and changing the column means rewriting every row
 * of every user's index. For other languages it degrades gently — words the English stemmer
 * does not recognise are kept whole on both sides, so they still match each other; what is lost
 * is stemming ("Seiten" does not match "Seite"), which 'simple' would not give either.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { EMBEDDING_DIM, embed, embedFailure, toVector } from "@/lib/ai/embeddings";
import type { KbSearchHit, KbSearchOptions } from "./types";

const DEFAULT_K = 6;
const DEFAULT_FLOOR = 0.15;
/** Per-list candidate pool = 2x the requested hits, capped so RRF stays cheap. */
const MAX_K_FOR_POOL = 30;

/** Numerics arrive as string from PGlite and as number from node-postgres. */
interface HitRow {
  id: string | number;
  url: string;
  heading_path: string | null;
  content: string;
  sim: number | string | null;
  score?: number | string | null;
}

/** Why a strict search (KbSearchOptions.strict) could not run: the database is down or the query failed. */
export class KbSearchError extends Error {
  constructor(
    readonly code: "search_failed",
    message: string,
  ) {
    super(message);
    this.name = "KbSearchError";
  }
}

/** The spellings one page may be stored under: http/https, www or not, trailing slash or not. */
export function urlVariants(url: string): string[] {
  try {
    const u = new URL(url);
    const host = u.host.replace(/^www\./i, "");
    const path = u.pathname.replace(/\/+$/, "");
    const out = new Set<string>([url]);
    for (const scheme of ["https:", "http:"]) for (const h of [host, `www.${host}`]) for (const p of [path, `${path}/`]) out.add(`${scheme}//${h}${p || "/"}${u.search}`);
    return [...out];
  } catch {
    return [url];
  }
}

/** websearch syntax a user may type in the search box: a quoted phrase, or a word to leave out. */
const WEBSEARCH_SYNTAX = /"|(^|\s)-\S/;

/** Words of a machine query kept for the keyword half, at most. */
const QUERY_TERMS = 20;
/** Too common to tell pages apart (Postgres drops its own stopwords too; these are the short list that matters here). */
const COMMON = new Set(
  "the and for are but not you your with this that from have has had was were will would can could should into onto about over than then them they their there these those what when where which while who whom why how all any each few more most other some such only own same very just also its our out off per via yet".split(" "),
);

/**
 * The words of a query the keyword half searches for: lower-cased, common words dropped, each once,
 * the longest (the most distinctive) first, at most QUERY_TERMS. Quotes, arrows and other operators
 * are just separators here, and so is a dash or dot at a word's edge.
 *
 * A dotted or joined word ("llms.txt", "robots.txt", "sitemap.xml", "node.js", "e-commerce") stays
 * whole AS WELL AS in its parts: Postgres indexes "llms.txt" as ONE token (a file name), so searching
 * only "llms" and "txt" found no page titled "What is llms.txt?". The parts still match a page that
 * writes the words apart.
 */
export function queryTerms(query: string): string[] {
  const words = String(query ?? "")
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}'’]*(?:[._-][\p{L}\p{N}][\p{L}\p{N}'’]*)*/gu) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  const keep = (w: string) => {
    const word = w.replace(/['’]s?$/, "");
    if (word.length < 3 || COMMON.has(word) || seen.has(word)) return;
    seen.add(word);
    out.push(word);
  };
  for (const w of words) {
    keep(w);
    if (/[._-]/.test(w)) for (const part of w.split(/[._-]/)) keep(part);
  }
  return out.sort((a, b) => b.length - a.length).slice(0, QUERY_TERMS);
}

/**
 * The tsquery for parameter $n: the query's distinctive words ORed (the parameter is then those
 * words, see lexicalText) — or, for the user's own search box only, websearch_to_tsquery.
 */
const tsquery = (websearch: boolean, n: number): string =>
  websearch ? `websearch_to_tsquery('english', $${n})` : `replace(plainto_tsquery('english', $${n})::text, ' & ', ' | ')::tsquery`;

/** What the keyword half is handed as its query text. */
const lexicalText = (query: string, websearch: boolean): string => (websearch ? query : queryTerms(query).join(" "));

const toHit = (row: HitRow, score: number): KbSearchHit => ({
  id: String(row.id),
  url: row.url,
  headingPath: row.heading_path ?? "",
  content: row.content,
  similarity: Number(row.sim) || 0,
  score,
});

export async function searchKnowledgeBase(
  property: string,
  query: string,
  opts: KbSearchOptions = {},
): Promise<KbSearchHit[]> {
  // A NUL makes Postgres refuse the whole statement (it aborted keyword scans as "kb_error").
  query = query.replace(/\u0000/g, " ");
  if (!property || !query.trim()) return [];
  const db = await pg();
  if (!db) {
    if (opts.strict) throw new KbSearchError("search_failed", "the database is not available");
    return [];
  }
  // Even from the search box, only a query that USES the syntax goes through websearch_to_tsquery:
  // a plain question ("how do I save crawl budget") ANDed every word and found nothing.
  const websearch = opts.websearch === true && WEBSEARCH_SYNTAX.test(query);
  const words = lexicalText(query, websearch);

  // No key (null), the key refused, or the caller already knows (queryVector: null — a refused key
  // is asked once per scan, not once per paragraph): the lexical half answers alone. A vector the
  // caller passes is reused instead of embedding the same text again.
  const embedding =
    opts.queryVector !== undefined
      ? opts.queryVector
      : await embed(query).catch((err: unknown) => {
          if (opts.report) opts.report.embedError = embedFailure(err);
          return null;
        });
  if (opts.report) {
    opts.report.mode = embedding ? "hybrid" : "keyword";
    opts.report.queryVector = embedding ?? null;
  }

  const k = opts.k ?? DEFAULT_K;
  const pool = 2 * Math.min(k, MAX_K_FOR_POOL);
  const floor = opts.floor ?? DEFAULT_FLOOR;

  /**
   * Extra predicates on kb_chunks, applied inside BOTH arms of the fusion.
   *
   * They have to be inside each arm rather than filtered afterwards: filtering the fused result
   * would leave the lexical and semantic pools full of excluded rows and quietly return fewer
   * hits than asked for.
   */
  const filters: string[] = [];
  if (opts.excludeKinds?.length) {
    filters.push(
      `k2.source_kind NOT IN (${opts.excludeKinds.map((x) => `'${x.replace(/'/g, "")}'`).join(",")})`,
    );
  }
  if (opts.excludeUsed) filters.push("p2.used_at IS NULL");

  const exists = filters.length
    ? ` AND EXISTS (
          SELECT 1 FROM kb_chunks k2
            JOIN kb_pages p2 ON p2.id = k2.page_id
           WHERE k2.id = kb_chunks.id AND ${filters.join(" AND ")}
        )`
    : "";
  // Excluded pages leave each arm's pool before it is ranked, not after. The array is always the
  // query's last parameter, numbered by the caller (`at`).
  const skip = [...new Set((opts.excludeUrls ?? []).filter(Boolean).flatMap(urlVariants))].slice(0, 2000);
  const extraAt = (at: number): string => `${exists}${skip.length ? ` AND NOT (kb_chunks.url = ANY($${at}::text[]))` : ""}`;
  const withSkip = (params: unknown[]): unknown[] => (skip.length ? [...params, skip] : params);

  if (!embedding) {
    if (!words.trim()) return [];
    try {
      // Every match ranked: no floor, as there is no similarity to hold it against.
      const { rows } = await db.query<HitRow>(
        `WITH q AS (SELECT ${tsquery(websearch, 1)} AS tsq)
         SELECT kb_chunks.id, kb_chunks.url, kb_chunks.heading_path, kb_chunks.content, 0 AS sim,
                ts_rank_cd(kb_chunks.fts, q.tsq) AS score
           FROM kb_chunks, q
          WHERE kb_chunks.property = $2 AND kb_chunks.fts @@ q.tsq${extraAt(4)}
          ORDER BY score DESC
          LIMIT $3`,
        withSkip([words, property, k]),
      );
      return rows.map((row) => toHit(row, Number(row.score) || 0));
    } catch (err) {
      if (opts.strict) throw new KbSearchError("search_failed", String((err as Error)?.message ?? err).slice(0, 200));
      return [];
    }
  }

  const vector = toVector(embedding);
  try {
    const { rows } = await db.query<HitRow>(
      `
      WITH q AS (SELECT ${tsquery(websearch, 2)} AS tsq),
      semantic AS (
        SELECT id,
               row_number() OVER (ORDER BY embedding::halfvec(${EMBEDDING_DIM}) <=> $1::halfvec(${EMBEDDING_DIM})) AS rk,
               1 - (embedding <=> $1::vector) AS sim
        FROM kb_chunks WHERE property = $3 AND embedding IS NOT NULL${extraAt(6)}
        ORDER BY embedding::halfvec(${EMBEDDING_DIM}) <=> $1::halfvec(${EMBEDDING_DIM})
        LIMIT $4
      ),
      lexical AS (
        SELECT id,
               row_number() OVER (ORDER BY ts_rank_cd(fts, q.tsq) DESC) AS rk
        FROM kb_chunks, q
        WHERE property = $3 AND fts @@ q.tsq${extraAt(6)}
        ORDER BY rk LIMIT $4
      ),
      fused AS (
        SELECT coalesce(s.id, l.id) AS id,
               coalesce(1.0 / (50 + s.rk), 0.0) + coalesce(1.0 / (50 + l.rk), 0.0) AS score,
               coalesce(s.sim, 0.0) AS sim
        FROM semantic s FULL OUTER JOIN lexical l ON s.id = l.id
      )
      SELECT k.id, k.url, k.heading_path, k.content, f.sim, f.score
      FROM fused f JOIN kb_chunks k ON k.id = f.id
      ORDER BY f.score DESC
      LIMIT $5
      `,
      withSkip([vector, words, property, pool, k]),
    );
    return rows
      .map((row) => toHit(row, Number(row.score) || 0))
      .filter((hit) => hit.similarity >= floor || hit.score > 0);
  } catch {
    try {
      const { rows } = await db.query<HitRow>(
        `SELECT id, url, heading_path, content, 1 - (embedding <=> $1::vector) AS sim
           FROM kb_chunks WHERE property=$2 AND embedding IS NOT NULL${extraAt(4)} ORDER BY embedding <=> $1::vector LIMIT $3`,
        withSkip([vector, property, k]),
      );
      return rows.map((row) => toHit(row, Number(row.sim) || 0)).filter((hit) => hit.similarity >= floor);
    } catch (err) {
      if (opts.strict) throw new KbSearchError("search_failed", String((err as Error)?.message ?? err).slice(0, 200));
      return [];
    }
  }
}
