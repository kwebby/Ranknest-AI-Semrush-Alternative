/**
 * Searching the Brain.
 *
 * Two retrievers, fused. Lexical catches what the user literally typed — a domain, a
 * keyword, a brand — which embeddings are notoriously vague about. Semantic catches the
 * "that chat about ranking in ChatGPT" kind of recall, where no word matches. Reciprocal rank
 * fusion (k = 60) combines them without pretending an ILIKE hit and a cosine distance are on
 * the same scale, and without any per-query tuning.
 *
 * Semantic only runs when an embeddings key is configured and quietly drops out when the
 * embedding call fails — search must still answer offline. Server-only.
 */

import { pg } from "@/lib/db/pg";
import { embed, embeddingsConfigured, toVector } from "@/lib/ai/embeddings";
import { BRAIN_RUN_KINDS, type BrainSearchHit } from "./types";
import { NODE_COLUMNS, likePattern, toNode, type NodeRow } from "./graph";
import { ensureScopesMigrated } from "./migrate";

const RRF_K = 60;
const MAX_K = 100;
const MIN_SIM = 0.2;

/** The summary text around the first matching word, or its opening when nothing matches. */
const snippetFor = (summary: string | null, q: string): string | null => {
  if (!summary) return null;
  const flat = summary.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  const lower = flat.toLowerCase();
  const needles = [q.toLowerCase(), ...q.toLowerCase().split(/\s+/).filter((w) => w.length >= 3)];
  let at = -1;
  for (const needle of needles) {
    at = lower.indexOf(needle);
    if (at >= 0) break;
  }
  if (at < 0) return flat.length > 180 ? `${flat.slice(0, 180).trim()}…` : flat;
  const start = Math.max(0, at - 70);
  const end = Math.min(flat.length, at + 110);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
};

export interface SearchBrainOptions {
  /**
   * "all" (default, the search box): every word must match, like a search engine.
   * "any": a node matching SOME of the words qualifies, ranked by how well — what chat context
   * needs, because a chat message is a sentence, and ANDing "can you look at the keyword
   * research I did…" matches nothing.
   */
  mode?: "all" | "any";
  /** Skip the embedding call entirely (chat context already made one for the KB). */
  lexicalOnly?: boolean;
  /** The Brain to search ("" = General). Nothing outside it is ever returned. */
  scope?: string;
  /** Run kinds only — entities matched on their own name add nothing to a prompt. */
  runsOnly?: boolean;
}

export async function searchBrain(q: string, k = 20, opts: SearchBrainOptions = {}): Promise<BrainSearchHit[]> {
  const query = String(q ?? "").trim().slice(0, 200);
  const limit = Math.min(MAX_K, Math.max(1, Math.floor(k) || 20));
  if (!query) return [];
  const db = await pg();
  if (!db) return [];
  await ensureScopesMigrated();
  const pool = Math.min(MAX_K * 2, limit * 2);

  const rows = new Map<string, NodeRow>();
  const lexRank = new Map<string, number>();
  const semRank = new Map<string, number>();

  try {
    // The query's own lexemes, OR-ed for "any" mode. Built by Postgres from the same English
    // config as the stored column, so stemming matches ("researched" finds "research").
    const tsq =
      opts.mode === "any"
        ? `(SELECT coalesce(string_agg(quote_literal(l), ' | '), quote_literal('zzqqnomatch'))::tsquery AS tsq
              FROM unnest(tsvector_to_array(to_tsvector('english', $1))) AS l)`
        : "(SELECT websearch_to_tsquery('english', $1) AS tsq)";
    const scope: string[] = [];
    const params: unknown[] = [query, likePattern(query), pool, opts.scope ?? ""];
    scope.push("n.scope = $4");
    if (opts.runsOnly) {
      params.push([...BRAIN_RUN_KINDS]);
      scope.push(`n.kind = ANY($${params.length}::text[])`);
    }
    // ILIKE on the whole input only makes sense for a short, name-like query.
    const likeArm = opts.mode === "any" || query.split(/\s+/).length > 4 ? "" : "n.label ILIKE $2 OR ";
    const lexical = await db.query<NodeRow>(
      `SELECT ${NODE_COLUMNS}
         FROM brain_nodes n CROSS JOIN ${tsq} AS q
        WHERE (${likeArm}n.fts @@ q.tsq)
          ${scope.length ? `AND ${scope.join(" AND ")}` : ""}
        ORDER BY (lower(n.label) = lower($1)) DESC,
                 (n.label ILIKE $2) DESC,
                 ts_rank_cd(n.fts, q.tsq) DESC,
                 n.hits DESC, n.last_seen_at DESC
        LIMIT $3`,
      params,
    );
    lexical.rows.forEach((row, i) => {
      rows.set(row.id, row);
      lexRank.set(row.id, i + 1);
    });
  } catch {
    // A tsquery the parser rejects still leaves semantic search.
  }

  if (!opts.lexicalOnly && (await embeddingsConfigured().catch(() => false))) {
    try {
      const vector = await embed(query);
      if (vector) {
        const semantic = await db.query<NodeRow & { sim: number | string }>(
          `SELECT ${NODE_COLUMNS}, 1 - (n.embedding <=> $1::vector) AS sim
             FROM brain_nodes n
            WHERE n.embedding IS NOT NULL
              AND n.scope = $3
              AND ($4::text[] IS NULL OR n.kind = ANY($4::text[]))
            ORDER BY n.embedding <=> $1::vector
            LIMIT $2`,
          [toVector(vector), pool, opts.scope ?? "", opts.runsOnly ? [...BRAIN_RUN_KINDS] : null],
        );
        let rank = 0;
        for (const row of semantic.rows) {
          if ((Number(row.sim) || 0) < MIN_SIM) continue;
          rank++;
          if (!rows.has(row.id)) rows.set(row.id, row);
          semRank.set(row.id, rank);
        }
      }
    } catch {
      // Offline or key rejected — lexical results stand alone.
    }
  }

  const fused = [...rows.keys()]
    .map((id) => {
      const l = lexRank.get(id);
      const s = semRank.get(id);
      const score = (l ? 1 / (RRF_K + l) : 0) + (s ? 1 / (RRF_K + s) : 0);
      const via: BrainSearchHit["via"] = l && s ? "both" : l ? "lexical" : "semantic";
      return { id, score, via };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  if (!fused.length) return [];

  // Importance for the returned nodes only: one grouped degree query.
  const degrees = new Map<string, number>();
  try {
    const ids = fused.map((f) => f.id);
    const d = await db.query<{ id: string; d: number }>(
      `SELECT id, count(*)::int AS d FROM (
         SELECT source AS id FROM brain_edges WHERE source = ANY($1::text[])
         UNION ALL
         SELECT target AS id FROM brain_edges WHERE target = ANY($1::text[])
       ) x GROUP BY id`,
      [ids],
    );
    for (const r of d.rows) degrees.set(r.id, Number(r.d) || 0);
  } catch {
    // Sizes fall back to hits alone.
  }

  return fused.map(({ id, score, via }) => {
    const row = rows.get(id) as NodeRow;
    const degree = degrees.get(id) ?? 0;
    const hits = Math.max(0, Number(row.hits) || 0);
    return {
      node: toNode({ ...row, degree, importance: 1 + Math.log(1 + hits) + 0.6 * Math.log(1 + degree) }),
      score: Math.round(score * 1e6) / 1e6,
      via,
      snippet: snippetFor(row.summary, query),
    };
  });
}
