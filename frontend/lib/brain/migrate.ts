/**
 * Splitting an existing Brain into one Brain per property — once, on upgrade.
 *
 * In older databases every node lived in one shared graph, and `brain_nodes.property` meant several
 * different things depending on who wrote it (see ./scope for what a Brain is now). This pass
 * gives every old node a home:
 *
 *   1. history rows get a scope — a chat from the property it was held under, an llms.txt from
 *      the site it was built for, an audit / backlink / competitor / AI-visibility run from its
 *      target when that target is one of the user's own sites; anything else is General;
 *   2. every old RUN node takes its history row's scope, or — for runs with no history row —
 *      the property it recorded (AI tool calls, KB searches, X drafts); seeded property nodes
 *      go to their own property's Brain;
 *   3. a run that belongs to a property moves to that Brain's id (`<scope>::kind:key`), and
 *      every topic, site, page … it pointed at is COPIED into that Brain with it — an entity
 *      two sites both touched becomes two nodes, one per Brain;
 *   4. edges follow their ends; an edge whose ends now sit in different Brains (a "similar"
 *      link between two sites' runs) is dropped — Brains share nothing;
 *   5. what is left is the General Brain, whose ids never change.
 *
 * Old nodes are recognisable by `scope IS NULL`, and everything written by this pass is
 * idempotent (inserts do nothing on conflict, deletes only touch old nodes), so a pass that is
 * interrupted — the app quit half way — simply resumes on the next start. The version is
 * recorded only after the whole pass succeeded. The graph as it was is kept in
 * brain_nodes_pre_scope / brain_edges_pre_scope, so the split can be undone.
 *
 * Server-only.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { readSites } from "@/lib/gsc/store";
import { listKbProperties } from "@/lib/kb/store";
import { BRAIN_RUN_KINDS } from "./types";
import { hostOf } from "./normalize";
import { brainKbNamespace, brainScopeOf, isBrainKbNamespace, scopeHost, GENERAL_SCOPE } from "./scope";
import { getBrainPref, pruneOrphanEntities, setBrainPref } from "./store";

export const SCOPE_VERSION = 1;
const VERSION_PREF = "scopeVersion";
const BATCH = 500;

type MigrateGlobal = typeof globalThis & { __brainScopeMigration?: Promise<void> };
const g = globalThis as MigrateGlobal;

const RUN_KINDS = new Set<string>(BRAIN_RUN_KINDS);
/** Tools whose history `query` is the site the run was about. */
const SITE_TOOLS = new Set(["backlinks", "domain", "audit", "aivis", "brandperf", "llms"]);

interface NodeRow {
  id: string;
  kind: string;
  property: string | null;
  scope: string | null;
  hid: string | null;
  /** meta.conversationId — the chat an AI tool call was made in. */
  conv: string | null;
}

interface EdgeRow {
  source: string;
  target: string;
  kind: string;
  weight: number | string;
  created_at: unknown;
}

const batches = <T>(items: T[], size = BATCH): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * host → the scope of the user's own property on that host ("" when it is not one of theirs).
 * A root property wins over a sub-folder one; a user whose only property on a host is a
 * sub-folder (https://kelmio.example/blog/) gets that sub-folder's Brain.
 */
export async function knownSites(): Promise<(host: string | null) => string> {
  const raw = [
    ...(await readSites().catch(() => [])).map((s) => s.siteUrl),
    ...(await listKbProperties().catch(() => []))
      .map((p) => p.property)
      .filter((p) => !isBrainKbNamespace(p) && !p.startsWith("x:@")),
  ];
  const byHost = new Map<string, string>();
  for (const value of raw) {
    const scope = brainScopeOf(value);
    const host = scopeHost(scope);
    // A root property wins over a sub-folder one on the same host.
    if (host && (!byHost.has(host) || scope === host)) byHost.set(host, scope);
  }
  return (host) => (host ? (byHost.get(host) ?? GENERAL_SCOPE) : GENERAL_SCOPE);
}

/**
 * The Brain for a property as the old chat stored it — a display name ("kelmio.example",
 * "kelmio.example (http)"), which does not say whether a sub-folder property was meant. Mapped
 * through the user's own sites; a label that matches none keeps its own host's Brain.
 */
export async function scopeForLabel(): Promise<(label: string | null | undefined) => string> {
  const forHost = await knownSites();
  return (label) => {
    const scope = brainScopeOf(label);
    if (!scope || scope.startsWith("x:@") || scope.includes("/")) return scope;
    return forHost(scopeHost(scope)) || scope;
  };
}

/**
 * Step 1: give every pre-scope history row its Brain.
 *
 * A chat is filed by the site its own tool calls ran against (`toolScope`: they recorded the
 * real siteUrl, sub-folder included) and only failing that by the display name it was saved
 * under, mapped through the user's own sites. AI visibility and brand performance keys are
 * "domain::brand::location::language" — the site is the part before the first "::".
 */
async function scopeHistory(
  db: Pg,
  scopeForHost: (host: string | null) => string,
  labelScope: (label: string | null | undefined) => string,
  toolScope: Map<string, string>,
): Promise<void> {
  const { rows } = await db.query<{ id: string; tool: string; query: string; chat_prop: string | null; site: string | null }>(
    `SELECT id, tool, query,
            data->'conversation'->>'property' AS chat_prop,
            data->'input'->>'siteUrl' AS site
       FROM history WHERE scope IS NULL`,
  );
  const ids: string[] = [];
  const scopes: string[] = [];
  for (const r of rows) {
    let scope = GENERAL_SCOPE;
    if (r.tool === "chat") scope = toolScope.get(r.query) ?? labelScope(r.chat_prop);
    else if (r.tool === "llms" && r.site) scope = brainScopeOf(r.site);
    else if (SITE_TOOLS.has(r.tool)) scope = scopeForHost(hostOf(r.query.split("::")[0]));
    ids.push(r.id);
    scopes.push(scope);
  }
  for (const part of batches(ids.map((id, i) => [id, scopes[i]] as const))) {
    await db.query(
      `UPDATE history h SET scope = v.scope
         FROM unnest($1::text[], $2::text[]) AS v(id, scope)
        WHERE h.id = v.id`,
      [part.map((p) => p[0]), part.map((p) => p[1])],
    );
  }
}

/** Where an old node belongs, for runs (and seeded property nodes, which behave like runs). */
function runScope(
  n: NodeRow,
  historyScope: Map<string, string>,
  scopeForHost: (h: string | null) => string,
  chatScope: Map<string, string>,
): string {
  if (n.hid && historyScope.has(n.hid)) return historyScope.get(n.hid) ?? GENERAL_SCOPE;
  switch (n.kind) {
    case "tool":
      // A tool call belongs to its chat's Brain. Its own `property` is not trustworthy: an X
      // Master chat or a chat with nothing selected recorded the FIRST connected site there.
      // No saved chat to follow (X Master chats never were) → General.
      return n.conv && chatScope.has(n.conv) ? (chatScope.get(n.conv) ?? GENERAL_SCOPE) : GENERAL_SCOPE;
    case "property":
    case "draft":
    case "chat":
      return brainScopeOf(n.property);
    case "search":
      return n.property ? brainScopeOf(n.property) : GENERAL_SCOPE;
    case "trend":
      return GENERAL_SCOPE;
    default:
      // A history run whose row is gone: its property, when it recorded one, is its target site.
      return n.property ? scopeForHost(hostOf(n.property)) : GENERAL_SCOPE;
  }
}

async function migrate(db: Pg): Promise<void> {
  const scopeForHost = await knownSites();
  const labelScope = await scopeForLabel();
  // The exact site each old chat's tool calls ran against, when they ran against one.
  const toolRows = await db
    .query<{ conv: string; property: string }>(
      `SELECT DISTINCT meta->>'conversationId' AS conv, property FROM brain_nodes
        WHERE kind = 'tool' AND scope IS NULL AND meta->>'conversationId' IS NOT NULL AND property IS NOT NULL`,
    )
    .catch(() => ({ rows: [] as { conv: string; property: string }[] }));
  const toolScope = new Map<string, string>();
  for (const r of toolRows.rows) if (!toolScope.has(r.conv)) toolScope.set(r.conv, brainScopeOf(r.property));
  await scopeHistory(db, scopeForHost, labelScope, toolScope);

  const { rows: nodes } = await db.query<NodeRow>(
    "SELECT id, kind, property, scope, meta->>'historyId' AS hid, meta->>'conversationId' AS conv FROM brain_nodes",
  );
  const legacy = nodes.filter((n) => n.scope === null);
  if (!legacy.length) return;

  // A copy of the graph as it was, inside the same database, before anything moves — so the
  // split can be undone if it ever goes wrong. Taken once (a resumed pass keeps the first copy);
  // a later release can drop these tables.
  await db.query("CREATE TABLE IF NOT EXISTS brain_nodes_pre_scope AS SELECT * FROM brain_nodes");
  await db.query("CREATE TABLE IF NOT EXISTS brain_edges_pre_scope AS SELECT * FROM brain_edges");

  const hids = [...new Set(legacy.map((n) => n.hid).filter((x): x is string => !!x))];
  const historyScope = new Map<string, string>();
  for (const part of batches(hids)) {
    const { rows } = await db.query<{ id: string; scope: string | null }>(
      "SELECT id, scope FROM history WHERE id = ANY($1::text[])",
      [part],
    );
    for (const r of rows) historyScope.set(r.id, r.scope ?? GENERAL_SCOPE);
  }

  // Each saved chat's Brain, for the tool calls made in it.
  const chats = await db
    .query<{ query: string; scope: string | null }>("SELECT query, scope FROM history WHERE tool = 'chat'")
    .catch(() => ({ rows: [] as { query: string; scope: string | null }[] }));
  const chatScope = new Map(chats.rows.map((r) => [r.query, r.scope ?? GENERAL_SCOPE] as const));

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isLegacy = (id: string) => byId.get(id)?.scope === null;
  /**
   * Old ids and ids written to General since share the General form. Decided by the node's
   * stored scope, never by looking for "::" in the id: AI-visibility keys contain "::".
   */
  const generalForm = (id: string) => {
    const scope = byId.get(id)?.scope;
    return scope === null || scope === "";
  };
  // Runs, and property nodes that were seeded for a site (they carry the site in `property`).
  // A property node a chat created is an entity like a topic: copied with the chats about it.
  const runLikeNode = (id: string) => {
    const n = byId.get(id);
    return !!n && (RUN_KINDS.has(n.kind) || (n.kind === "property" && !!n.property));
  };

  // Old runs (and seeded property nodes) → their Brain.
  const scopeOfRun = new Map<string, string>();
  for (const n of legacy) if (runLikeNode(n.id)) scopeOfRun.set(n.id, runScope(n, historyScope, scopeForHost, chatScope));
  // A node already written under the new scheme keeps the Brain it is in.
  const scopeOf = (id: string): string | null =>
    scopeOfRun.get(id) ?? (byId.get(id)?.scope !== null ? (byId.get(id)?.scope ?? null) : null);
  /**
   * A General-format id (old, or written to General since) inside a Brain. Ids that already
   * carry a Brain keep it. Entities are keyed this way rather than by "is old", so an old run
   * pointing at a topic some newer General event also touched still gets its own copy.
   */
  const mapId = (id: string, scope: string): string => (scope && generalForm(id) ? `${scope}::${id}` : id);

  const { rows: edges } = await db.query<EdgeRow>("SELECT source, target, kind, weight, created_at FROM brain_edges");
  const within = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind === "within" && !runLikeNode(e.target)) {
      (within.get(e.source) ?? within.set(e.source, []).get(e.source)!).push(e.target);
    }
  }

  // Entity copies each Brain needs, with how many of that Brain's runs point at them.
  const need = new Map<string, Map<string, Set<string>>>(); // scope → entity id → run ids
  const want = (scope: string, entity: string, run: string) => {
    const inScope = need.get(scope) ?? need.set(scope, new Map()).get(scope)!;
    (inScope.get(entity) ?? inScope.set(entity, new Set()).get(entity)!).add(run);
  };
  const newEdges: { source: string; target: string; kind: string; weight: number; at: string }[] = [];
  const at = (value: unknown) =>
    value instanceof Date ? value.toISOString() : typeof value === "string" ? value : new Date().toISOString();

  for (const e of edges) {
    const touchesLegacy = isLegacy(e.source) || isLegacy(e.target);
    if (!touchesLegacy) continue;
    const sRun = runLikeNode(e.source);
    const tRun = runLikeNode(e.target);
    const weight = Number(e.weight) || 1;
    if (sRun && tRun) {
      const a = scopeOf(e.source);
      const b = scopeOf(e.target);
      // Brains share nothing: a link between two Brains' runs is dropped.
      if (a === null || a !== b) continue;
      newEdges.push({ source: mapId(e.source, a), target: mapId(e.target, a), kind: e.kind, weight, at: at(e.created_at) });
    } else if (sRun || tRun) {
      const run = sRun ? e.source : e.target;
      const entity = sRun ? e.target : e.source;
      const scope = scopeOf(run);
      if (scope === null) continue;
      want(scope, entity, run);
      newEdges.push({
        source: sRun ? mapId(run, scope) : mapId(entity, scope),
        target: sRun ? mapId(entity, scope) : mapId(run, scope),
        kind: e.kind,
        weight,
        at: at(e.created_at),
      });
    }
    // entity → entity (page → site) is rebuilt per Brain below, from the pages each Brain has.
  }
  for (const [scope, entities] of need) {
    const queue = [...entities.keys()];
    for (let i = 0; i < queue.length; i++) {
      const page = queue[i];
      for (const site of within.get(page) ?? []) {
        if (!entities.has(site)) {
          entities.set(site, new Set());
          queue.push(site);
        }
        newEdges.push({ source: mapId(page, scope), target: mapId(site, scope), kind: "within", weight: 1, at: new Date().toISOString() });
      }
    }
  }

  // Copies: moved runs keep their own hits; an entity copy counts the runs of its Brain.
  const copies: { old: string; neu: string; scope: string; hits: number | null }[] = [];
  const movedRuns: string[] = [];
  for (const [id, scope] of scopeOfRun) {
    if (!scope || !isLegacy(id)) continue;
    copies.push({ old: id, neu: mapId(id, scope), scope, hits: null });
    movedRuns.push(id);
  }
  for (const [scope, entities] of need) {
    if (!scope) continue;
    for (const [id, runs] of entities) {
      if (!generalForm(id)) continue;
      copies.push({ old: id, neu: mapId(id, scope), scope, hits: Math.max(1, runs.size) });
    }
  }

  for (const part of batches(copies)) {
    await db.query(
      `INSERT INTO brain_nodes (id, scope, kind, label, summary, ref, href, property, weight, hits, meta, embedding, created_at, last_seen_at)
       SELECT v.neu, v.scope, n.kind, n.label, n.summary, n.ref, n.href, n.property, n.weight,
              COALESCE(v.hits, n.hits), n.meta, n.embedding, n.created_at, n.last_seen_at
         FROM unnest($1::text[], $2::text[], $3::text[], $4::int[]) AS v(old, neu, scope, hits)
         JOIN brain_nodes n ON n.id = v.old
       ON CONFLICT (id) DO NOTHING`,
      [part.map((c) => c.old), part.map((c) => c.neu), part.map((c) => c.scope), part.map((c) => c.hits)],
    );
  }

  const uniqueEdges = new Map(newEdges.map((e) => [JSON.stringify([e.source, e.target, e.kind]), e]));
  for (const part of batches([...uniqueEdges.values()].filter((e) => e.source !== e.target))) {
    await db.query(
      `INSERT INTO brain_edges (source, target, kind, weight, created_at)
       SELECT v.source, v.target, v.kind, v.weight, v.at
         FROM unnest($1::text[], $2::text[], $3::text[], $4::real[], $5::timestamptz[]) AS v(source, target, kind, weight, at)
        WHERE EXISTS (SELECT 1 FROM brain_nodes n WHERE n.id = v.source)
          AND EXISTS (SELECT 1 FROM brain_nodes n WHERE n.id = v.target)
       ON CONFLICT (source, target, kind) DO NOTHING`,
      [
        part.map((e) => e.source),
        part.map((e) => e.target),
        part.map((e) => e.kind),
        part.map((e) => Math.min(5, Math.max(0.05, e.weight))),
        part.map((e) => e.at),
      ],
    );
  }

  // The moved runs' indexed summaries follow them into their Brain's KB namespace.
  const moved = copies.filter((c) => movedRuns.includes(c.old));
  for (const part of batches(moved)) {
    const args = [part.map((c) => c.old), part.map((c) => c.neu), part.map((c) => brainKbNamespace(c.scope))];
    await db
      .query(
        `UPDATE kb_pages p SET property = v.ns, url = 'brain://' || v.neu
           FROM unnest($1::text[], $2::text[], $3::text[]) AS v(old, neu, ns)
          WHERE p.property = 'brain' AND p.url = 'brain://' || v.old`,
        args,
      )
      .catch(() => undefined);
    await db
      .query(
        `UPDATE kb_chunks c SET property = v.ns, url = 'brain://' || v.neu
           FROM unnest($1::text[], $2::text[], $3::text[]) AS v(old, neu, ns)
          WHERE c.property = 'brain' AND c.url = 'brain://' || v.old`,
        args,
      )
      .catch(() => undefined);
  }

  // The originals of what moved go; old entities General no longer points at go with them.
  for (const part of batches(movedRuns)) {
    await db.query("DELETE FROM brain_nodes WHERE scope IS NULL AND id = ANY($1::text[])", [part]);
  }
  const leftovers = legacy.filter((n) => !runLikeNode(n.id)).map((n) => n.id);
  for (const part of batches(leftovers)) await pruneOrphanEntities(part).catch(() => 0);

  await db.query("UPDATE brain_nodes SET scope = '' WHERE scope IS NULL");
}

/**
 * Run the split once. Every Brain read and write awaits this, so nothing reads a half-moved
 * graph and nothing new lands in the old one while it moves. Never throws; a failed pass is
 * retried on the next call.
 */
export function ensureScopesMigrated(): Promise<void> {
  g.__brainScopeMigration ??= (async () => {
    try {
      const db = await pg();
      if (!db) {
        g.__brainScopeMigration = undefined;
        return;
      }
      const done = Number(await getBrainPref(VERSION_PREF).catch(() => null)) || 0;
      if (done >= SCOPE_VERSION) return;
      await migrate(db);
      await setBrainPref(VERSION_PREF, SCOPE_VERSION);
    } catch (err) {
      console.warn("[brain] splitting into per-property Brains failed; will retry", err);
      g.__brainScopeMigration = undefined;
    }
  })();
  return g.__brainScopeMigration;
}
