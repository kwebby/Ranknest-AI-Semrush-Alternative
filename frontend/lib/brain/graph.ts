/**
 * Reading the Brain as a graph.
 *
 * The client renders a force layout, which gets unusable (and slow) past a few thousand
 * nodes, while a heavy user's brain can hold far more. So a full read is a RANKED slice:
 * each node gets an importance of `1 + ln(1+hits) + 0.6·ln(1+degree)` — logarithmic so one
 * keyword seen 400 times does not flatten everything else — and the top `limit` are kept,
 * with only the edges between them.
 *
 * A `since` read is different on purpose. It powers live growth: the UI polls with the
 * cursor from its last payload and animates whatever appeared. Ranking there would silently
 * drop a new low-importance node forever, so it returns everything newer than the cursor,
 * oldest first and bounded, and the cursor only advances as far as what was returned.
 *
 * Every read is ONE Brain (`scope`, see ./scope; "" is General). Edges never cross Brains, so
 * scoping the nodes scopes everything drawn from them.
 *
 * Every entry point degrades to an empty graph with zeroed stats when the database is down.
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { embeddingSource } from "@/lib/ai/embeddings";
import {
  BRAIN_ENTITY_KINDS,
  BRAIN_RUN_KINDS,
  type BrainEdge,
  type BrainEdgeKind,
  type BrainGraph,
  type BrainGraphQuery,
  type BrainNeighbor,
  type BrainNode,
  type BrainNodeDetail,
  type BrainNodeKind,
  type BrainStats,
} from "./types";
import { indexableSummarySql, iso } from "./store";
import { GENERAL_SCOPE } from "./scope";
import { ensureScopesMigrated } from "./migrate";

export const DEFAULT_LIMIT = 600;
export const MAX_LIMIT = 3000;
const SINCE_LIMIT = 500;
const SINCE_EDGE_LIMIT = 2000;
const NEIGHBOR_LIMIT = 60;

const ALL_KINDS = new Set<string>([...BRAIN_RUN_KINDS, ...BRAIN_ENTITY_KINDS]);
const EDGE_KINDS = new Set<string>(["mentions", "about", "similar", "derived", "within", "follows"]);

export const isNodeKind = (value: unknown): value is BrainNodeKind =>
  typeof value === "string" && ALL_KINDS.has(value);

export const emptyStats = (embeddings = false): BrainStats => ({
  nodes: 0,
  edges: 0,
  byKind: {},
  addedToday: 0,
  lastActivity: null,
  embeddings,
  pendingBackfill: 0,
});

/** The importance expression, given a degree column. Shared so search ranks the same way. */
export const IMPORTANCE_SQL = (degree: string): string =>
  `(1 + ln(1 + GREATEST(n.hits, 0)) + 0.6 * ln(1 + COALESCE(${degree}, 0)))`;

/** Per-node degree over the whole edge table. */
const DEGREE_CTE = `deg AS (
  SELECT id, count(*)::int AS d FROM (
    SELECT source AS id FROM brain_edges
    UNION ALL
    SELECT target AS id FROM brain_edges
  ) x GROUP BY id
)`;

/** Columns every node read selects, with `n` as the node alias. */
export const NODE_COLUMNS =
  "n.id, n.scope, n.kind, n.label, n.summary, n.href, n.property, n.hits, n.created_at, n.last_seen_at, n.touched_at";

export interface NodeRow {
  id: string;
  scope?: string | null;
  kind: string;
  label: string;
  summary: string | null;
  href: string | null;
  property: string | null;
  hits: number | string | null;
  created_at: unknown;
  last_seen_at: unknown;
  /** Write time — what the live cursor follows. Not exposed to the client. */
  touched_at?: unknown;
  importance?: number | string | null;
  degree?: number | string | null;
}

export const toNode = (row: NodeRow): BrainNode => ({
  id: row.id,
  scope: row.scope ?? GENERAL_SCOPE,
  kind: row.kind as BrainNodeKind,
  label: row.label,
  summary: row.summary ?? null,
  href: row.href ?? null,
  property: row.property ?? null,
  weight: Math.round((Number(row.importance) || 1) * 1000) / 1000,
  hits: Number(row.hits) || 0,
  degree: Number(row.degree) || 0,
  createdAt: iso(row.created_at),
  lastSeenAt: iso(row.last_seen_at),
});

interface EdgeRow {
  source: string;
  target: string;
  kind: string;
  weight: number | string;
  created_at: unknown;
  touched_at?: unknown;
}

const toEdge = (row: EdgeRow): BrainEdge => ({
  source: row.source,
  target: row.target,
  kind: (EDGE_KINDS.has(row.kind) ? row.kind : "mentions") as BrainEdgeKind,
  weight: Math.round((Number(row.weight) || 1) * 1000) / 1000,
  createdAt: iso(row.created_at),
});

/** Escape LIKE wildcards so a search for "100%" means the literal text. */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const validIso = (value: string | undefined): string | null => {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/* ------------------------------------------------------------------ stats */

/**
 * A node worth drawing and counting: any run, or an entity that something still points at.
 * Two probes, not one `source = n.id OR target = n.id`: the OR defeats both edge indexes and
 * PGlite never ANALYZEs, so the planner scanned every edge once per node — seconds to a minute
 * on a grown Brain, with the whole server (PGlite runs in-process) frozen meanwhile.
 */
const LIVE_NODE = `(n.kind NOT IN ('term','prompt','brand','page','site','account')
  OR EXISTS (SELECT 1 FROM brain_edges e WHERE e.source = n.id)
  OR EXISTS (SELECT 1 FROM brain_edges e WHERE e.target = n.id))`;

/**
 * Whether a node id (as a tombstone key carries it) belongs to a Brain. A General id starts with
 * its kind ("term:…"); another Brain's starts with its scope ("kelmio.example::…"). "::" alone
 * proves nothing — AI-visibility run keys contain it.
 */
const GENERAL_ID = new RegExp(`^(?:${[...ALL_KINDS].join("|")}):`);
const inScopeId = (id: string, scope: string): boolean =>
  scope ? id.startsWith(`${scope}::`) : GENERAL_ID.test(id) && !/^[^:]*\.[^:]*::/.test(id);

export async function getBrainStats(scope: string = GENERAL_SCOPE): Promise<BrainStats> {
  // Whenever the Brain is looked at, make sure existing history reflects the current extractor.
  // Runs once per process in the background; a no-op once the recorded version is current.
  void import("./backfill").then((m) => m.ensureExtractorCurrent()).catch(() => undefined);
  await ensureScopesMigrated();
  // Activity that never went through history (X Master, carousels, KB syncs …), once.
  void import("./activity-backfill").then((m) => m.ensureActivityBackfilled()).catch(() => undefined);
  const via = await embeddingSource().catch(() => null);
  const embeddings = via !== null;
  const db = await pg();
  if (!db) return emptyStats(embeddings);
  try {
    // Counts use the same rule as the drawing: an entity nothing points at is a leftover and is
    // not shown, so it is not counted either — otherwise the header disagrees with the map.
    // pendingBackfill is this Brain's: the page's "grow" button fills only the Brain it shows.
    const totals = await db.query<{ nodes: number; edges: number; added: number; last: unknown; pending: number; bare: number }>(
      `SELECT
         (SELECT count(*)::int FROM brain_nodes n WHERE n.scope = $1 AND ${LIVE_NODE}) AS nodes,
         (SELECT count(*)::int FROM brain_edges e JOIN brain_nodes s ON s.id = e.source WHERE s.scope = $1) AS edges,
         (SELECT count(*)::int FROM brain_nodes n
           WHERE n.scope = $1 AND ${LIVE_NODE} AND n.created_at > now() - interval '24 hours') AS added,
         (SELECT max(last_seen_at) FROM brain_nodes WHERE scope = $1) AS last,
         (SELECT count(*)::int FROM history h
           WHERE COALESCE(h.scope, '') = $1
             AND NOT EXISTS (SELECT 1 FROM brain_ingested b WHERE b.source_key = 'history:' || h.id)) AS pending,
         -- Run summaries kept for keyword search only (lib/brain/ingest countUnembedded, same rule).
         (SELECT count(*)::int FROM brain_nodes n
           WHERE n.scope = $1 AND n.embedding IS NULL
             AND ${indexableSummarySql("n.summary")} AND n.kind <> ALL($2::text[])) AS bare`,
      [scope, [...BRAIN_ENTITY_KINDS]],
    );
    const kinds = await db.query<{ kind: string; n: number }>(
      `SELECT n.kind, count(*)::int AS n FROM brain_nodes n WHERE n.scope = $1 AND ${LIVE_NODE} GROUP BY n.kind`,
      [scope],
    );
    const byKind: BrainStats["byKind"] = {};
    for (const row of kinds.rows) if (isNodeKind(row.kind)) byKind[row.kind] = Number(row.n) || 0;
    const t = totals.rows[0];
    return {
      nodes: Number(t?.nodes) || 0,
      edges: Number(t?.edges) || 0,
      byKind,
      addedToday: Number(t?.added) || 0,
      lastActivity: t?.last ? iso(t.last) : null,
      embeddings,
      pendingBackfill: Number(t?.pending) || 0,
      unembedded: Number(t?.bare) || 0,
      embeddingsVia: via,
    };
  } catch {
    return emptyStats(embeddings);
  }
}

/* ------------------------------------------------------------------ graph */

/** The stats last sent per Brain, reused by since-reads that found nothing new. */
const lastStats = new Map<string, BrainStats>();

export async function getBrainGraph(query: BrainGraphQuery = {}): Promise<BrainGraph> {
  const scope = query.scope ?? GENERAL_SCOPE;
  // Lazy: an idle since-read reuses the last stats instead of recomputing them.
  let statsMemo: Promise<BrainStats> | null = null;
  const statsPromise = {
    then<T>(fn: (s: BrainStats) => T) {
      statsMemo ??= getBrainStats(scope);
      return statsMemo.then(fn);
    },
  } as PromiseLike<BrainStats>;
  const since = validIso(query.since);
  const empty = async (): Promise<BrainGraph> => ({
    nodes: [],
    edges: [],
    stats: await statsPromise,
    cursor: since,
    truncated: false,
  });

  const db = await pg();
  if (!db) return empty();
  await ensureScopesMigrated();

  try {
    const limit = since
      ? SINCE_LIMIT
      : Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(query.limit) || DEFAULT_LIMIT)));
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const where: string[] = [`n.scope = ${bind(scope)}`];
    const kinds = (query.kinds ?? []).filter(isNodeKind);
    if (kinds.length) where.push(`n.kind = ANY(${bind(kinds)}::text[])`);
    const q = query.q?.trim().slice(0, 200);
    if (q) {
      const p = bind(likePattern(q));
      where.push(`(n.label ILIKE ${p} OR n.summary ILIKE ${p})`);
    }
    if (since) {
      const s = bind(since);
      where.push(`n.touched_at > ${s}::timestamptz`);
    }

    // An entity nothing points at is a leftover, not a memory. Runs always draw — a lone run is
    // still something the user did. (A since-read never needs this: new entities arrive with
    // their edges.)
    if (!since) {
      where.push(`NOT (n.kind IN ('term','prompt','brand','page','site','account') AND COALESCE(d.d, 0) = 0)`);
    }

    const order = since
      ? "n.touched_at ASC, n.id ASC"
      : `importance DESC, n.last_seen_at DESC`;
    const { rows } = await db.query<NodeRow>(
      `WITH ${DEGREE_CTE}
       SELECT ${NODE_COLUMNS}, ${IMPORTANCE_SQL("d.d")} AS importance
         FROM brain_nodes n LEFT JOIN deg d ON d.id = n.id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY ${order}
        LIMIT ${bind(limit + 1)}`,
      params,
    );

    let truncated = rows.length > limit;
    const nodes = rows.slice(0, limit).map(toNode);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const ids = [...byId.keys()];

    let edges: BrainEdge[] = [];
    let edgeTouched: string[] = [];
    let edgesTruncated = false;
    if (since) {
      // Live growth: edges new since the cursor, or touching a new node. Their far ends may be
      // old nodes the client already has; those are included too so every edge is closed.
      // Only edges written after the cursor. New nodes' edges are new by construction, and a
      // re-touched hub's old edges are already on the client — sending them (the old OR on the
      // node ids) let a hub with thousands of edges crowd the genuinely new ones past the limit.
      const res = await db.query<EdgeRow>(
        `SELECT e.source, e.target, e.kind, e.weight, e.created_at, e.touched_at
           FROM brain_edges e JOIN brain_nodes s ON s.id = e.source
          WHERE e.touched_at > $1::timestamptz AND s.scope = $3
          ORDER BY e.touched_at ASC LIMIT $2`,
        [since, SINCE_EDGE_LIMIT + 1, scope],
      );
      if (res.rows.length > SINCE_EDGE_LIMIT) {
        res.rows.length = SINCE_EDGE_LIMIT;
        edgesTruncated = true;
      }
      edgeTouched = res.rows.map((r) => iso(r.touched_at));
      edges = res.rows.map(toEdge);
      const missing = [...new Set(edges.flatMap((e) => [e.source, e.target]))].filter((id) => !byId.has(id));
      if (missing.length) {
        const extra = await db.query<NodeRow>(
          `WITH ${DEGREE_CTE}
           SELECT ${NODE_COLUMNS}, ${IMPORTANCE_SQL("d.d")} AS importance
             FROM brain_nodes n LEFT JOIN deg d ON d.id = n.id
            WHERE n.id = ANY($1::text[])`,
          [missing],
        );
        for (const row of extra.rows) byId.set(row.id, toNode(row));
      }
      edges = edges.filter((e) => byId.has(e.source) && byId.has(e.target));
    } else if (ids.length) {
      const res = await db.query<EdgeRow>(
        `SELECT source, target, kind, weight, created_at FROM brain_edges
          WHERE source = ANY($1::text[]) AND target = ANY($1::text[])`,
        [ids],
      );
      edges = res.rows.map(toEdge);
    }

    const outNodes = [...byId.values()];
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    for (const n of outNodes) n.degree = degree.get(n.id) ?? 0;

    // The cursor only covers what the payload's NEW nodes and edges reached, so a bounded
    // `since` read resumes exactly where it stopped.
    let cursor: string | null = since;
    const bump = (value: string) => {
      if (!cursor || value > cursor) cursor = value;
    };
    // The cursor is a WRITE time (touched_at), so it keeps moving while a backfill lands rows
    // whose event times are months old.
    for (const row of rows.slice(0, limit)) bump(iso(row.touched_at ?? row.last_seen_at));
    // A capped read must not let edge times jump the cursor past nodes it has not returned yet.
    if (!(since && truncated)) {
      if (since) for (const t of edgeTouched) bump(t);
      else for (const e of edges) bump(e.createdAt);
    } else if (cursor && since) {
      // Every node of one event shares that event's timestamp, and the query is strictly
      // "newer than". A cap that lands inside such a group would skip its tail forever, so the
      // cursor stops a millisecond short of the last returned time: the group is re-sent (the
      // client merges by id) and the next read still moves forward.
      const back = new Date(Date.parse(cursor) - 1).toISOString();
      if (back > since) cursor = back;
    }

    if (edgesTruncated) truncated = true;

    let removed: BrainGraph["removed"];
    if (since) {
      const tomb = await db
        .query<{ kind: string; key: string; touched_at: unknown }>(
          "SELECT kind, key, touched_at FROM brain_tombstones WHERE touched_at > $1::timestamptz ORDER BY touched_at ASC LIMIT 2000",
          [since],
        )
        .catch(() => ({ rows: [] as { kind: string; key: string; touched_at: unknown }[] }));
      if (tomb.rows.length) {
        const gone = { nodes: [] as string[], edges: [] as { source: string; target: string; kind: BrainEdgeKind }[] };
        for (const t of tomb.rows) {
          // A node forgotten and then re-created after the cursor is alive: it is in `nodes`.
          if (t.kind === "node" && inScopeId(t.key, scope) && !byId.has(t.key)) gone.nodes.push(t.key);
          if (t.kind === "edge") {
            try {
              const [source, target, kind] = JSON.parse(t.key) as [string, string, BrainEdgeKind];
              if (!inScopeId(source, scope)) continue;
              if (!edges.some((e) => e.source === source && e.target === target && e.kind === kind)) {
                gone.edges.push({ source, target, kind });
              }
            } catch {
              // malformed key — skip
            }
          }
          if (!truncated) bump(iso(t.touched_at));
        }
        if (gone.nodes.length || gone.edges.length) removed = gone;
      }
    }

    // An idle live poll changes nothing, so it should not pay for a full stats pass every 4s.
    const changed = !since || outNodes.length > 0 || edges.length > 0 || !!removed;
    const cached = lastStats.get(scope);
    const stats = changed || !cached ? await statsPromise : cached;
    lastStats.set(scope, stats);
    return { nodes: outNodes, edges, stats, cursor, truncated, ...(removed ? { removed } : {}) };
  } catch {
    return empty();
  }
}

/* ------------------------------------------------------------------ one node */

interface NeighborRow extends NodeRow {
  edge_kind: string;
  edge_weight: number | string;
  direction: "in" | "out";
}

/**
 * One node with its neighbours. With `scope`, a node from another Brain is treated as missing —
 * what AI chat's Brain tools rely on so a chat about one site can never open another's memory.
 * Null only when it isn't there: a failed read throws, so it's never mistaken for something forgotten.
 */
export async function getBrainNode(id: string, scope?: string): Promise<BrainNodeDetail | null> {
  if (!id) return null;
  const db = await pg();
  if (!db) throw new Error("db_unavailable");
  await ensureScopesMigrated();
  const { rows } = await db.query<NodeRow & { meta: unknown }>(
    `SELECT ${NODE_COLUMNS}, n.meta,
            (SELECT count(*)::int FROM brain_edges e WHERE e.source = n.id)
              + (SELECT count(*)::int FROM brain_edges e WHERE e.target = n.id) AS degree
       FROM brain_nodes n WHERE n.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  if (scope !== undefined && (row.scope ?? GENERAL_SCOPE) !== scope) return null;
  const degree = Number(row.degree) || 0;
  const node = toNode({
    ...row,
    importance: 1 + Math.log(1 + Math.max(0, Number(row.hits) || 0)) + 0.6 * Math.log(1 + degree),
  });

  const nb = await db.query<NeighborRow>(
    `SELECT * FROM (
       SELECT ${NODE_COLUMNS}, e.kind AS edge_kind, e.weight AS edge_weight, 'out' AS direction
         FROM brain_edges e JOIN brain_nodes n ON n.id = e.target WHERE e.source = $1
       UNION ALL
       SELECT ${NODE_COLUMNS}, e.kind AS edge_kind, e.weight AS edge_weight, 'in' AS direction
         FROM brain_edges e JOIN brain_nodes n ON n.id = e.source WHERE e.target = $1
     ) x
     ORDER BY edge_weight DESC, hits DESC, last_seen_at DESC
     LIMIT $2`,
    [id, NEIGHBOR_LIMIT],
  );

  // Neighbour importance needs their global degree — one grouped query, not one per row.
  const nbIds = [...new Set(nb.rows.map((r) => r.id))];
  const degrees = new Map<string, number>();
  if (nbIds.length) {
    const d = await db.query<{ id: string; d: number }>(
      `SELECT id, count(*)::int AS d FROM (
         SELECT source AS id FROM brain_edges WHERE source = ANY($1::text[])
         UNION ALL
         SELECT target AS id FROM brain_edges WHERE target = ANY($1::text[])
       ) x GROUP BY id`,
      [nbIds],
    );
    for (const r of d.rows) degrees.set(r.id, Number(r.d) || 0);
  }

  const neighbors: BrainNeighbor[] = nb.rows.map((r) => {
    const deg = degrees.get(r.id) ?? 0;
    return {
      ...toNode({
        ...r,
        degree: deg,
        importance: 1 + Math.log(1 + Math.max(0, Number(r.hits) || 0)) + 0.6 * Math.log(1 + deg),
      }),
      edgeKind: (EDGE_KINDS.has(r.edge_kind) ? r.edge_kind : "mentions") as BrainEdgeKind,
      direction: r.direction === "in" ? "in" : "out",
      edgeWeight: Math.round((Number(r.edge_weight) || 1) * 1000) / 1000,
    };
  });

  const meta = row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
    ? (row.meta as Record<string, unknown>)
    : {};
  // Internal bookkeeping, not something the UI should show.
  const { embeddedHash: _hash, indexedHash: _indexed, fromResults: _results, ...visibleMeta } = meta;
  void _hash;
  void _indexed;
  void _results;

  return { ...node, degree, meta: visibleMeta, neighbors };
}
