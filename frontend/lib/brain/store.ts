/**
 * Batched writes for the Brain tables (brain_nodes / brain_edges / brain_ingested).
 *
 * PGlite is ONE connection behind a promise chain, and every other feature in the app shares
 * it. A tool run touches a run node, up to ~60 entity nodes and as many edges; written row by
 * row that is a hundred round-trips queued in front of whatever page the user is looking
 * at. So every write here is a single multi-row statement per table, chunked only to keep the
 * parameter count sane.
 *
 * Two Postgres rules shape the SQL:
 *  - `INSERT … ON CONFLICT DO UPDATE` refuses to touch the same row twice in one statement,
 *    so every batch is de-duplicated by key BEFORE it is sent.
 *  - brain_edges has `CHECK (source <> target)`; one self-loop would fail the whole batch, so
 *    they are filtered here rather than trusted to callers.
 *
 * Every function resolves quietly when the database is unavailable. Callers are background
 * work; nothing here may surface as a page error. Each one joins the transaction it's called in,
 * if there is one (./tx), so none of them may call pg() itself. Server-only.
 */

import { toVector } from "@/lib/ai/embeddings";
import { BRAIN_RUN_KINDS, type BrainEdgeKind, type BrainNodeKind } from "./types";
import { brainKbNamespace } from "./scope";
import { brainDb, type BrainDb } from "./tx";

/** SQL matching every Brain KB namespace ('brain' for General, 'brain:<scope>' for the rest). */
export const BRAIN_KB_SQL = "(property = 'brain' OR property LIKE 'brain:%')";

/**
 * A run summary worth indexing: 20+ characters once ASCII whitespace is trimmed off both ends.
 * ONE rule, in JS (lib/brain/ingest embedNow) and SQL (what counts as waiting for meaning-based
 * search, and what the backfills pick): when they disagreed (JS trim vs raw SQL length) a padded
 * short summary counted as waiting forever, and the Brain page read the nodes its asked backfill
 * could never embed as a refused key.
 */
export const SUMMARY_MIN = 20;
const ASCII_SPACE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;
export const hasIndexableSummary = (summary: string | null | undefined): boolean =>
  (summary ?? "").replace(ASCII_SPACE, "").length >= SUMMARY_MIN;
/** hasIndexableSummary in SQL, on the `summary` column (qualify it with `col` inside a join). */
export const indexableSummarySql = (col = "summary"): string =>
  `length(btrim(coalesce(${col}, ''), ' ' || chr(9) || chr(10) || chr(11) || chr(12) || chr(13))) >= ${SUMMARY_MIN}`;

/** A node as written. Absent optional fields leave the stored value alone. */
export interface NodeWrite {
  id: string;
  /** The Brain the node lives in ("" = General). Part of the id already; stored for filtering. */
  scope: string;
  kind: BrainNodeKind;
  label: string;
  summary?: string | null;
  ref?: string | null;
  href?: string | null;
  property?: string | null;
  meta?: Record<string, unknown>;
  /** When it happened; defaults to now. */
  at?: string;
}

export interface EdgeWrite {
  source: string;
  target: string;
  kind: BrainEdgeKind;
  weight?: number;
  at?: string;
}

/** Rows per statement. 10 params per node → 2,000 params, well inside Postgres' limit. */
const CHUNK = 200;

const chunks = <T>(items: T[], size = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** An ISO timestamp we are willing to store — garbage and far-future dates fall back to now. */
export const safeAt = (at: string | undefined | null): string => {
  if (at) {
    const t = Date.parse(at);
    if (Number.isFinite(t) && t <= Date.now() + 60_000 && t > Date.parse("2000-01-01")) {
      return new Date(t).toISOString();
    }
  }
  return new Date().toISOString();
};

/** Timestamps come back as Date from PGlite and as string from node-postgres. */
export const iso = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : value;
  }
  return new Date(0).toISOString();
};

/** SQL list literal of run kinds — constants, never user input. */
export const RUN_KINDS_SQL = BRAIN_RUN_KINDS.map((k) => `'${k}'`).join(",");

/** Merge duplicates in one batch: later fields win, meta objects merge. */
const dedupeNodes = (nodes: NodeWrite[]): NodeWrite[] => {
  const byId = new Map<string, NodeWrite>();
  for (const node of nodes) {
    if (!node.id || !node.label) continue;
    const prev = byId.get(node.id);
    if (!prev) {
      byId.set(node.id, { ...node });
      continue;
    }
    byId.set(node.id, {
      ...prev,
      label: node.label || prev.label,
      summary: node.summary ?? prev.summary,
      ref: node.ref ?? prev.ref,
      href: node.href ?? prev.href,
      property: node.property ?? prev.property,
      meta: { ...(prev.meta ?? {}), ...(node.meta ?? {}) },
      at: node.at ?? prev.at,
    });
  }
  return [...byId.values()];
};

/**
 * Upsert nodes in one statement per chunk.
 *
 * `countHit` decides whether an existing node's `hits` grows: true for the run node and the
 * entities a NEW event touched, false when an event is only being refreshed (a chat re-saving
 * after every turn must not make its keywords look ten times as important).
 */
export async function upsertNodes(nodes: NodeWrite[], opts: { countHit: boolean }): Promise<void> {
  const list = dedupeNodes(nodes);
  if (!list.length) return;
  const db = await brainDb();
  if (!db) return;
  const inc = opts.countHit ? 1 : 0;

  for (const part of chunks(list)) {
    const params: unknown[] = [];
    const rows = part.map((node) => {
      const base = params.length;
      params.push(
        node.id,
        node.scope ?? "",
        node.kind,
        node.label.slice(0, 300),
        node.summary ?? null,
        node.ref ?? null,
        node.href ?? null,
        node.property ?? null,
        JSON.stringify(node.meta ?? {}),
        safeAt(node.at),
      );
      const p = (i: number) => `$${base + i}`;
      return `(${p(1)},${p(2)},${p(3)},${p(4)},${p(5)},${p(6)},${p(7)},${p(8)},${p(9)}::jsonb,${p(10)}::timestamptz,${p(10)}::timestamptz)`;
    });
    // created_at / last_seen_at are the EVENT's time, not the ingest time: a backfilled audit
    // from March must not read as activity today. touched_at is the write time, and it is what
    // the live cursor follows, so backfilled rows still reach an open Brain view as they land.
    await db.query(
      `INSERT INTO brain_nodes (id, scope, kind, label, summary, ref, href, property, meta, created_at, last_seen_at)
       VALUES ${rows.join(",")}
       ON CONFLICT (id) DO UPDATE SET
         label        = COALESCE(NULLIF(EXCLUDED.label, ''), brain_nodes.label),
         summary      = COALESCE(EXCLUDED.summary, brain_nodes.summary),
         ref          = COALESCE(EXCLUDED.ref, brain_nodes.ref),
         href         = COALESCE(EXCLUDED.href, brain_nodes.href),
         property     = COALESCE(EXCLUDED.property, brain_nodes.property),
         hits         = brain_nodes.hits + ${inc},
         meta         = brain_nodes.meta || EXCLUDED.meta,
         created_at   = LEAST(brain_nodes.created_at, EXCLUDED.created_at),
         last_seen_at = GREATEST(brain_nodes.last_seen_at, EXCLUDED.last_seen_at),
         touched_at   = date_trunc('milliseconds', now())`,
      params,
    );
  }
}

/**
 * Upsert edges. A repeated edge grows by 0.25 up to 5, so a keyword that three runs share is
 * visibly more strongly tied than one seen once.
 */
export async function upsertEdges(edges: EdgeWrite[], opts: { grow?: boolean } = {}): Promise<void> {
  const grow = opts.grow !== false;
  const byKey = new Map<string, EdgeWrite>();
  for (const edge of edges) {
    if (!edge.source || !edge.target || edge.source === edge.target) continue;
    byKey.set(JSON.stringify([edge.source, edge.target, edge.kind]), edge);
  }
  const list = [...byKey.values()];
  if (!list.length) return;
  const db = await brainDb();
  if (!db) return;
  const now = new Date().toISOString();

  for (const part of chunks(list)) {
    const params: unknown[] = [];
    const rows = part.map((edge) => {
      const base = params.length;
      const weight = Number.isFinite(edge.weight) ? Math.min(5, Math.max(0.05, edge.weight as number)) : 1;
      params.push(edge.source, edge.target, edge.kind, weight, edge.at ? safeAt(edge.at) : now);
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4}::real,$${base + 5}::timestamptz)`;
    });
    // Only edges whose two ends exist: a node deleted between the two statements must not
    // fail the whole batch on the foreign key.
    await db.query(
      `INSERT INTO brain_edges (source, target, kind, weight, created_at)
       SELECT v.source, v.target, v.kind, v.weight, v.created_at
         FROM (VALUES ${rows.join(",")}) AS v(source, target, kind, weight, created_at)
        WHERE EXISTS (SELECT 1 FROM brain_nodes n WHERE n.id = v.source)
          AND EXISTS (SELECT 1 FROM brain_nodes n WHERE n.id = v.target)
       ON CONFLICT (source, target, kind) DO UPDATE SET
         weight     = ${grow ? "LEAST(brain_edges.weight + 0.25, 5)" : "brain_edges.weight"},
         touched_at = date_trunc('milliseconds', now())`,
      params,
    );
  }
}

/**
 * Remember that something disappeared, so a live view polling with `since` can drop it too.
 * Kept for a day — far longer than any open Brain page needs — then swept on the next write.
 */
export async function tombstone(items: { kind: "node" | "edge"; key: string }[]): Promise<void> {
  if (!items.length) return;
  const db = await brainDb();
  if (!db) return;
  await db
    .query(
      `INSERT INTO brain_tombstones (kind, key)
       SELECT * FROM unnest($1::text[], $2::text[])
       ON CONFLICT (kind, key) DO UPDATE SET touched_at = date_trunc('milliseconds', now())`,
      [items.map((i) => i.kind), items.map((i) => i.key)],
    )
    .catch(() => undefined);
  await db.query("DELETE FROM brain_tombstones WHERE touched_at < now() - interval '1 day'").catch(() => undefined);
}

export const edgeTombKey = (source: string, target: string, kind: string): string =>
  JSON.stringify([source, target, kind]);

/**
 * Drop the content edges a refreshed run no longer has. Edges listed in `keep` survive so the
 * upsert that follows strengthens them. Returns the targets whose edge was removed — the only
 * entities this refresh can have orphaned.
 */
export async function clearRunEdges(
  nodeId: string,
  keep: { target: string; kind: string }[] = [],
): Promise<string[]> {
  const db = await brainDb();
  if (!db) return [];
  const { rows } = await db.query<{ target: string; kind: string }>(
    `DELETE FROM brain_edges e
      WHERE e.source = $1 AND e.kind IN ('mentions','about')
        AND NOT EXISTS (
          SELECT 1 FROM unnest($2::text[], $3::text[]) AS k(target, kind)
           WHERE k.target = e.target AND k.kind = e.kind
        )
      RETURNING e.target, e.kind`,
    [nodeId, keep.map((k) => k.target), keep.map((k) => k.kind)],
  );
  await tombstone(rows.map((r) => ({ kind: "edge" as const, key: edgeTombKey(nodeId, r.target, r.kind) })));
  return rows.map((r) => r.target);
}

/**
 * Delete entities that no run points at any more.
 *
 * A chat that changed topic re-links to its new topics, and without this its old ones stay
 * behind as lone dots — or worse, as a page+site pair that only link to EACH OTHER, which a
 * plain "no edges" rule would keep forever. An entity survives if a run still references it,
 * or (for a site) if a surviving page belongs to it. Pages are pruned before sites so a site
 * held only by pruned pages goes too. Only `candidates` are considered: this is cleanup after
 * one replace, never a sweep that could remove something another feature is about to link.
 */
export async function pruneOrphanEntities(candidates: string[]): Promise<number> {
  const ids = [...new Set(candidates)].filter(Boolean);
  if (!ids.length) return 0;
  const db = await brainDb();
  if (!db) return 0;
  const runKinds = [...BRAIN_RUN_KINDS];
  const referencedByRun = `EXISTS (
      SELECT 1 FROM brain_edges e JOIN brain_nodes r ON r.id = e.source
       WHERE e.target = n.id AND r.kind = ANY($2::text[])
    ) OR EXISTS (
      SELECT 1 FROM brain_edges e JOIN brain_nodes r ON r.id = e.target
       WHERE e.source = n.id AND r.kind = ANY($2::text[])
    )`;
  // The sites the candidate pages belong to, read before those pages (and their `within`
  // edges) are deleted: a site held only by pruned pages must go too. Ids are never parsed —
  // they carry a scope prefix — so the link is taken from the graph itself.
  const pageSites = await db.query<{ site: string }>(
    `SELECT e.target AS site FROM brain_edges e JOIN brain_nodes p ON p.id = e.source
      WHERE p.id = ANY($1::text[]) AND p.kind = 'page' AND e.kind = 'within'`,
    [ids],
  );
  // Pages (and every non-site entity) first.
  const first = await db.query<{ id: string }>(
    `DELETE FROM brain_nodes n
      WHERE n.id = ANY($1::text[])
        -- A property node a chat created (no site recorded) is an entity like a topic; the
        -- property hubs seeded for a connected site carry it and are never pruned.
        AND (n.kind IN ('term','prompt','brand','page','account') OR (n.kind = 'property' AND n.property IS NULL))
        AND NOT (${referencedByRun})
      RETURNING n.id`,
    [ids, runKinds],
  );
  // Sites: a site this run pointed at directly is a candidate; so is the site of any page it
  // pointed at. The delete below only takes those nothing holds any more.
  const siteCandidates = [...ids, ...pageSites.rows.map((r) => r.site)];
  let prunedSites: string[] = [];
  if (siteCandidates.length) {
    const res = await db.query<{ id: string }>(
      `DELETE FROM brain_nodes n
        WHERE n.id = ANY($1::text[])
          AND n.kind = 'site'
          AND NOT (${referencedByRun})
          AND NOT EXISTS (SELECT 1 FROM brain_edges e WHERE e.target = n.id AND e.kind = 'within')
          AND NOT EXISTS (SELECT 1 FROM brain_edges e WHERE e.source = n.id AND e.kind = 'within')
        RETURNING n.id`,
      [[...new Set(siteCandidates)], runKinds],
    );
    prunedSites = res.rows.map((r) => r.id);
  }
  await tombstone(
    [...first.rows.map((r) => r.id), ...prunedSites].map((id) => ({ kind: "node" as const, key: id })),
  );
  return first.rows.length + prunedSites.length;
}

export async function isIngested(sourceKey: string): Promise<boolean> {
  const db = await brainDb();
  if (!db) return false;
  const { rows } = await db.query("SELECT 1 FROM brain_ingested WHERE source_key = $1", [sourceKey]);
  return rows.length > 0;
}

export async function markIngested(sourceKeys: string[]): Promise<void> {
  const keys = [...new Set(sourceKeys.filter(Boolean))];
  if (!keys.length) return;
  const db = await brainDb();
  if (!db) return;
  await db.query(
    `INSERT INTO brain_ingested (source_key)
     SELECT unnest($1::text[])
     ON CONFLICT (source_key) DO UPDATE SET ingested_at = now()`,
    [keys],
  );
}

export async function setEmbedding(id: string, vector: number[]): Promise<void> {
  const db = await brainDb();
  if (!db || !vector.length) return;
  await db.query("UPDATE brain_nodes SET embedding = $2::vector WHERE id = $1", [id, toVector(vector)]);
}

/** Other RUN nodes in the same Brain semantically close to a vector, best first. */
export async function similarRuns(
  id: string,
  vector: number[],
  opts: { k: number; minSim: number; scope: string },
): Promise<{ id: string; sim: number }[]> {
  const db = await brainDb();
  if (!db || !vector.length) return [];
  const { rows } = await db.query<{ id: string; sim: number | string }>(
    `SELECT id, 1 - (embedding <=> $1::vector) AS sim
       FROM brain_nodes
      WHERE embedding IS NOT NULL AND id <> $2 AND kind IN (${RUN_KINDS_SQL}) AND scope = $4
      ORDER BY embedding <=> $1::vector
      LIMIT $3`,
    [toVector(vector), id, Math.max(1, opts.k * 3), opts.scope],
  );
  return rows
    .map((row) => ({ id: row.id, sim: Number(row.sim) || 0 }))
    .filter((row) => row.sim >= opts.minSim)
    .slice(0, opts.k);
}

/** The most recent node of a kind — used to chain consecutive searches. */
export async function latestNode(kind: BrainNodeKind): Promise<{ id: string; lastSeenAt: string } | null> {
  const db = await brainDb();
  if (!db) return null;
  const { rows } = await db.query<{ id: string; last_seen_at: unknown }>(
    "SELECT id, last_seen_at FROM brain_nodes WHERE kind = $1 ORDER BY last_seen_at DESC LIMIT 1",
    [kind],
  );
  return rows[0] ? { id: rows[0].id, lastSeenAt: iso(rows[0].last_seen_at) } : null;
}

/* ------------------------------------------------------------------ forgetting */

/**
 * Forget one node: the node, every edge touching it (FK cascade), its text in the brain KB
 * namespace, and any entity it leaves orphaned. brain_ingested is deliberately kept — clearing
 * it would let the next backfill re-create exactly what the user just asked to forget.
 */
export async function forgetNode(id: string): Promise<boolean> {
  return (await forgetNodes([id])) > 0;
}

/**
 * Forget nodes as forgetNode does, all of them together, so clearing a whole tool takes a few
 * statements instead of several for each node. Returns how many of `ids` were there.
 */
export async function forgetNodes(ids: string[]): Promise<number> {
  const db = await brainDb();
  const asked = [...new Set(ids)].filter(Boolean);
  if (!db || !asked.length) return 0;
  // A chat's tool calls repeat what the user asked in it, so forgetting the chat forgets them
  // — read from the graph before the chat's edges go: a tool call is one node shared by every
  // chat that made the same call, so only those derived from these chats and no other chat go.
  // (Notes the user asked the chat to remember are theirs to keep.)
  const tools = await db.query<{ id: string }>(
    `SELECT DISTINCT e.source AS id FROM brain_edges e
       JOIN brain_nodes c ON c.id = e.target AND c.kind = 'chat'
       JOIN brain_nodes t ON t.id = e.source AND t.kind = 'tool'
      WHERE e.target = ANY($1::text[]) AND e.kind = 'derived'
        AND NOT EXISTS (
          SELECT 1 FROM brain_edges o JOIN brain_nodes oc ON oc.id = o.target AND oc.kind = 'chat'
           WHERE o.source = e.source AND o.kind = 'derived' AND o.target <> ALL($1::text[]))`,
    [asked],
  );
  const all = [...new Set([...asked, ...tools.rows.map((t) => t.id)])];
  const neighbours = await db.query<{ other: string }>(
    `SELECT target AS other FROM brain_edges WHERE source = ANY($1::text[])
     UNION SELECT source FROM brain_edges WHERE target = ANY($1::text[])`,
    [all],
  );
  const { rows: gone } = await db.query<{ id: string; scope: string | null }>(
    "DELETE FROM brain_nodes WHERE id = ANY($1::text[]) RETURNING id, scope",
    [all],
  );
  if (!gone.length) return 0;
  await db
    .query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL} AND url = ANY($1::text[])`, [gone.map((n) => `brain://${n.id}`)])
    .catch(() => undefined);
  await tombstone(gone.map((n) => ({ kind: "node" as const, key: n.id })));
  await forgetInBackup(db, gone.map((n) => legacyIdOf(n.id, n.scope)));
  await pruneOrphanEntities(neighbours.rows.map((r) => r.other)).catch(() => 0);
  const there = new Set(gone.map((n) => n.id));
  return asked.filter((id) => there.has(id)).length;
}

/** The id a node had before Brains were split per property (lib/brain/migrate). */
export function legacyIdOf(id: string, scope: string | null): string {
  return scope && id.startsWith(`${scope}::`) ? id.slice(scope.length + 2) : id;
}

/**
 * The split's safety copy (brain_*_pre_scope) must not keep what the user asked to forget.
 * The tables exist only on data dirs that went through that one-time split.
 */
export async function forgetInBackup(db: BrainDb, ids: string[]): Promise<void> {
  if (!ids.length) return;
  // Asked first, not tried: in a transaction, a statement on a missing table would cancel everything.
  const { rows } = await db.query<{ edges: boolean; nodes: boolean }>(
    "SELECT to_regclass('brain_edges_pre_scope') IS NOT NULL AS edges, to_regclass('brain_nodes_pre_scope') IS NOT NULL AS nodes",
  );
  if (rows[0]?.edges) {
    await db
      .query("DELETE FROM brain_edges_pre_scope WHERE source = ANY($1::text[]) OR target = ANY($1::text[])", [ids])
      .catch(() => undefined);
  }
  if (rows[0]?.nodes) await db.query("DELETE FROM brain_nodes_pre_scope WHERE id = ANY($1::text[])", [ids]).catch(() => undefined);
}

/** Forgetting a whole Brain retires the split's safety copy: it would still hold that Brain. */
async function dropScopeBackup(db: BrainDb): Promise<void> {
  await db.query("DROP TABLE IF EXISTS brain_edges_pre_scope").catch(() => undefined);
  await db.query("DROP TABLE IF EXISTS brain_nodes_pre_scope").catch(() => undefined);
}

/**
 * Forget one Brain entirely — or, with no scope, every Brain. The ingest ledger is kept on
 * purpose — see forgetNode — so nothing already recorded comes back on the next backfill;
 * only activity from now on is remembered.
 */
export async function forgetAll(scope?: string): Promise<void> {
  const db = await brainDb();
  if (!db) return;
  if (scope === undefined) {
    const ids = await db.query<{ id: string }>("SELECT id FROM brain_nodes");
    await db.query("DELETE FROM brain_edges");
    await db.query("DELETE FROM brain_nodes");
    await db.query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL}`).catch(() => undefined);
    await tombstone(ids.rows.map((r) => ({ kind: "node" as const, key: r.id })));
    await dropScopeBackup(db);
    return;
  }
  // Edges never cross Brains, so the cascade from the node delete takes exactly this Brain's.
  const ids = await db.query<{ id: string }>("DELETE FROM brain_nodes WHERE scope = $1 RETURNING id", [scope]);
  await db.query("DELETE FROM kb_pages WHERE property = $1", [brainKbNamespace(scope)]).catch(() => undefined);
  await tombstone(ids.rows.map((r) => ({ kind: "node" as const, key: r.id })));
  await dropScopeBackup(db);
}

export async function getBrainPref(key: string): Promise<unknown> {
  const db = await brainDb();
  if (!db) return null;
  const { rows } = await db.query<{ value: unknown }>("SELECT value FROM brain_prefs WHERE key = $1", [key]);
  return rows[0]?.value ?? null;
}

export async function setBrainPref(key: string, value: unknown): Promise<void> {
  const db = await brainDb();
  if (!db) throw new Error("db_unavailable");
  await db.query(
    `INSERT INTO brain_prefs (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}
