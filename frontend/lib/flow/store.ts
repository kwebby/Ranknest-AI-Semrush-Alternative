/**
 * Persistence for AI Flow canvases (the `flows` table).
 *
 * The canvas autosaves on a 2.5s debounce, so `saveFlow` is a whole-document
 * overwrite of nodes/edges/viewport — there is no partial patch. `name` and
 * `property` go through COALESCE instead, so a save that omits them (an autosave
 * fired before the title input has been touched) can never blank them out. A save
 * that names a `property` moves the document, so the canvas names one only when the
 * user picked it; `defaultProperty` only fills in a missing one, checked in the
 * UPDATE itself, so it can never move a document (components/flow/autosave.ts).
 *
 * Every function degrades to null/[] when PGlite is unavailable, exactly like the
 * rest of the app: a missing database makes Flow read-only, not broken.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { mergeCanvasSave, verOf, type KeptNode } from "@/lib/flow/merge";
import type { FlowRecord, FlowSaveInput, FlowSummary } from "@/lib/flow/types";

/** Raw `flows` row — timestamps arrive as Date, JSONB already parsed. */
interface FlowRow {
  id: string;
  seq: number | string;
  name: string;
  property: string | null;
  nodes: FlowRecord["nodes"] | null;
  edges: FlowRecord["edges"] | null;
  viewport: FlowRecord["viewport"];
  created_at: Date | null;
  updated_at: Date | null;
}

interface FlowListRow {
  id: string;
  seq: number | string;
  name: string;
  property: string | null;
  n: number | string | null;
  updated_at: Date | null;
}

function toFlow(row: FlowRow): FlowRecord {
  return {
    id: row.id,
    seq: Number(row.seq),
    name: row.name,
    property: row.property,
    nodes: row.nodes ?? [],
    edges: row.edges ?? [],
    viewport: row.viewport,
    createdAt: row.created_at ? row.created_at.toISOString() : null,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  };
}

/** The 100 most recently touched canvases, optionally scoped to one property. */
export async function listFlows(property?: string | null): Promise<FlowSummary[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<FlowListRow>(
    `SELECT id, seq, name, property, jsonb_array_length(nodes) AS n, updated_at
     FROM flows ${property ? "WHERE property = $1" : ""} ORDER BY updated_at DESC LIMIT 100`,
    property ? [property] : [],
  );
  return rows.map((row) => ({
    id: row.id,
    seq: Number(row.seq),
    name: row.name,
    property: row.property,
    nodeCount: Number(row.n) || 0,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  }));
}

export async function getFlow(id: string): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<FlowRow>("SELECT * FROM flows WHERE id = $1", [id]);
  return rows[0] ? toFlow(rows[0]) : null;
}

/** Lookup by the short id in the URL (/flow/12). */
export async function getFlowBySeq(seq: number): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<FlowRow>("SELECT * FROM flows WHERE seq = $1", [seq]);
  return rows[0] ? toFlow(rows[0]) : null;
}

/** For JSON.stringify: Postgres refuses JSONB with a NUL or half an emoji, which lost everything in that save. */
const storable = (_key: string, value: unknown): unknown =>
  typeof value === "string" ? value.replace(/\u0000/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd") : value;

export async function createFlow(
  property: string | null,
  name = "Untitled flow",
): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<FlowRow>(
    "INSERT INTO flows (property, name) VALUES ($1, $2) RETURNING *",
    [property, name],
  );
  return toFlow(rows[0]);
}

/**
 * The canvas's save. Returns what the row now says about itself, the nodes as written, and the
 * nodes whose stored version won (`kept`), or null when there is no database or no such flow.
 *
 * Not a blind overwrite any more: a node AI chat (or the Planner) changed after the canvas last
 * saw it keeps its stored content, and a node appended since stays (lib/flow/merge.ts). Read and
 * write happen in one transaction, so a chat write cannot land between them.
 */
export async function saveFlow(
  input: FlowSaveInput,
): Promise<(Omit<FlowSummary, "nodeCount"> & { nodes: FlowRecord["nodes"]; kept: KeptNode[] }) | null> {
  const db = await pg();
  if (!db) return null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows: found } = await client.query<{ nodes: unknown; edges: unknown }>("SELECT nodes, edges FROM flows WHERE id = $1", [input.id]);
    if (!found[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const merged = mergeCanvasSave(found[0], { nodes: input.nodes, edges: input.edges }, input.known ?? null);
    const { rows } = await client.query<Omit<FlowListRow, "n">>(
      `UPDATE flows SET
         name = COALESCE($2, name),
         property = COALESCE($3, property, $7),
         nodes = $4, edges = $5, viewport = $6, updated_at = now()
       WHERE id = $1
       RETURNING id, seq, name, property, updated_at`,
      [
        input.id,
        input.name ?? null,
        input.property ?? null,
        JSON.stringify(merged.nodes, storable),
        JSON.stringify(merged.edges, storable),
        input.viewport ? JSON.stringify(input.viewport, storable) : null,
        input.defaultProperty ?? null,
      ],
    );
    await client.query("COMMIT");
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      seq: Number(row.seq),
      name: row.name,
      property: row.property,
      updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
      nodes: merged.nodes,
      kept: merged.kept,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteFlow(id: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM flows WHERE id = $1", [id]);
  // Images paid for and kept for its posts go too.
  (await import("@/lib/ai/paid-images")).forgetPaidImages({ tool: "flow", id });
}

/* ------------------------------------------------------------------ single-node access (the Planner) */

/**
 * A new canvas that already holds its first nodes, in one INSERT. The Planner's "New document"
 * creates a flow with one document node; doing that as create-then-save would leave an empty
 * flow in AI Flow's list if the second write never happened.
 */
export async function createFlowWithNodes(
  property: string | null,
  name: string,
  nodes: FlowRecord["nodes"],
): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<FlowRow>(
    "INSERT INTO flows (property, name, nodes) VALUES ($1, $2, $3::jsonb) RETURNING *",
    [property, name, JSON.stringify(nodes, storable)],
  );
  return rows[0] ? toFlow(rows[0]) : null;
}

export interface FlowNodeLookup {
  flow: { id: string; seq: number; name: string; property: string | null; updatedAt: string | null };
  /** The node record ({ id, type, position, data }), or null when the flow no longer has it. */
  node: FlowRecord["nodes"][number] | null;
}

/**
 * One node of a flow without shipping the rest of the canvas — a planner card re-reads its
 * document every time the window regains focus, and a big flow is hundreds of nodes.
 * Null when there is no database or no such flow.
 */
export async function getFlowNode(flowId: string, nodeId: string): Promise<FlowNodeLookup | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Omit<FlowListRow, "n"> & { node: FlowRecord["nodes"][number] | null }>(
    `SELECT id, seq, name, property, updated_at,
       (SELECT e.n
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(nodes) = 'array' THEN nodes ELSE '[]'::jsonb END) AS e(n)
         WHERE e.n->>'id' = $2 LIMIT 1) AS node
     FROM flows WHERE id = $1`,
    [flowId, nodeId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    flow: {
      id: row.id,
      seq: Number(row.seq),
      name: row.name,
      property: row.property,
      updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
    },
    node: row.node ?? null,
  };
}

/** A node's `data.ver` in SQL (`e.n` is the node), 0 when it has none or something unreadable. */
const NODE_VER_SQL = `(CASE WHEN jsonb_typeof(e.n->'data'->'ver') = 'number' THEN (e.n->'data'->>'ver')::numeric ELSE 0 END)`;

/**
 * Merge `patch` into ONE node's `data`, in a single statement, leaving every other node exactly
 * as stored. The Planner edits an AI Flow document from outside its canvas; a read-modify-write
 * of the whole `nodes` array would race AI Flow's own autosave of the other nodes, and the
 * whole-document PUT is the canvas's contract, not ours. A string `title` also renames the flow
 * (when not blank), so AI Flow's list shows what the planner card shows.
 *
 * The caller decides which keys are allowed. Returns the updated flow, or null when there is no
 * database, no such flow, or the flow no longer has that node.
 *
 * `renameFlow: false` keeps the flow's name when the node is one part of a bigger canvas (AI chat
 * editing a social post must not rename the canvas after it).
 *
 * Every patch stamps the node's `data.ver` one higher, so an open canvas holding the older copy
 * cannot save it back over this change (lib/flow/merge.ts). `ifVer` saves only onto that version
 * (the Planner's overlay: a document AI chat changed while it was open is not overwritten); a
 * mismatch also returns null — getFlowNode tells it apart from a deleted node.
 */
export async function patchFlowNode(
  flowId: string,
  nodeId: string,
  patch: Record<string, unknown>,
  opts: { renameFlow?: boolean; ifVer?: number } = {},
): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  const title = opts.renameFlow !== false && typeof patch.title === "string" ? patch.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const ifVer = typeof opts.ifVer === "number" && Number.isFinite(opts.ifVer) ? opts.ifVer : null;
  const { rows } = await db.query<FlowRow>(
    `UPDATE flows SET
       nodes = (
         SELECT jsonb_agg(
                  CASE WHEN e.n->>'id' = $2
                       THEN jsonb_set(e.n, '{data}',
                              (CASE WHEN jsonb_typeof(e.n->'data') = 'object' THEN e.n->'data' ELSE '{}'::jsonb END)
                                || $3::jsonb
                                || jsonb_build_object('ver', ${NODE_VER_SQL} + 1))
                       ELSE e.n END
                  ORDER BY e.ord)
         FROM jsonb_array_elements(flows.nodes) WITH ORDINALITY AS e(n, ord)
       ),
       name = COALESCE($4, name),
       updated_at = now()
     WHERE id = $1 AND nodes @> jsonb_build_array(jsonb_build_object('id', $2::text))
       AND ($5::numeric IS NULL OR (
         SELECT ${NODE_VER_SQL}
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(flows.nodes) = 'array' THEN flows.nodes ELSE '[]'::jsonb END) AS e(n)
          WHERE e.n->>'id' = $2 LIMIT 1) = $5::numeric)
     RETURNING *`,
    [flowId, nodeId, JSON.stringify(patch, storable), title || null, ifVer],
  );
  return rows[0] ? toFlow(rows[0]) : null;
}

/**
 * Add nodes (and the edges that wire them in) to the end of a canvas, in a single statement,
 * leaving every node already there exactly as stored — AI chat's repurpose and research append to
 * a document's canvas the way the canvas's own "All socials" does, without a read-modify-write of
 * the whole array that would race the canvas's autosave. Returns the updated flow, or null when
 * there is no database or no such flow.
 *
 * Each new node carries `data.ver` 1: a canvas that was open before it arrived never saw it, so
 * its next save keeps it instead of dropping it as deleted (lib/flow/merge.ts).
 */
export async function appendFlowNodes(
  flowId: string,
  nodes: FlowRecord["nodes"],
  edges: FlowRecord["edges"] = [],
): Promise<FlowRecord | null> {
  const db = await pg();
  if (!db) return null;
  nodes = nodes.map((n) => {
    const data = n.data && typeof n.data === "object" && !Array.isArray(n.data) ? (n.data as Record<string, unknown>) : {};
    return { ...n, data: { ...data, ver: Math.max(1, verOf(n)) } };
  });
  const { rows } = await db.query<FlowRow>(
    `UPDATE flows SET
       nodes = (CASE WHEN jsonb_typeof(nodes) = 'array' THEN nodes ELSE '[]'::jsonb END) || $2::jsonb,
       edges = (CASE WHEN jsonb_typeof(edges) = 'array' THEN edges ELSE '[]'::jsonb END) || $3::jsonb,
       updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [flowId, JSON.stringify(nodes, storable), JSON.stringify(edges, storable)],
  );
  return rows[0] ? toFlow(rows[0]) : null;
}
