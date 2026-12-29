/**
 * Folding events into the Brain.
 *
 * Ingestion is a side effect of everything else the user does, so its two hard rules are
 * about NOT getting in the way:
 *
 *  1. It never throws and never makes a caller wait. `recordBrainEvent` hands the work to a
 *     queue and returns; a failure is swallowed (a missing node is recoverable by backfill, a
 *     broken tool page is not).
 *  2. It never piles work onto PGlite. There is one connection for the whole app, so ingest
 *     runs through ONE serial queue: a chat that saves after every turn, a backfill of 500
 *     rows and a burst of palette searches all go single file, each event as a handful of
 *     batched statements. Embedding is a second serial queue because it waits on the network,
 *     and holding the write queue open during an HTTP call would stall the next event for
 *     nothing.
 *
 * Both queues and the search debounce live on `globalThis`, not in module scope: Next.js
 * evaluates this module once per route bundle, and per-bundle queues would run concurrently
 * against the same database — exactly what the queue exists to prevent.
 *
 * Every event names its Brain (`scope`, see ./scope) and everything it writes — the run node,
 * its entities, the sites implied by its pages, its edges — lives in that Brain alone.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { pg } from "@/lib/db/pg";
import { embedForIndex, embeddingsConfigured } from "@/lib/ai/embeddings";
import { spendHeld } from "@/lib/ai/no-spend";
import { chunkMarkdown } from "@/lib/kb/chunk";
import { upsertPage } from "@/lib/kb/store";
import {
  BRAIN_ENTITY_KINDS,
  BRAIN_RUN_KINDS,
  type BrainEdgeKind,
  type BrainEntityRef,
  type BrainEvent,
  type BrainNodeKind,
} from "./types";
import { eventFromHistory, termEntities, type BrainHistoryRow } from "./extract";
import { clip, entityKey, hostOf, nodeIdFor, normPrompt, normProperty, normTerm, normUrl, propertyHost, urlsIn } from "./normalize";
import { GENERAL_SCOPE, brainKbNamespace, brainScopeOf } from "./scope";
import { ensureScopesMigrated } from "./migrate";
import { FROM_RESULTS, resultIdOf, resultItem, resultsOf, stillSaved } from "./results";
import { brainDb } from "./tx";
import {
  type EdgeWrite,
  type NodeWrite,
  BRAIN_KB_SQL,
  clearRunEdges,
  getBrainPref,
  hasIndexableSummary,
  indexableSummarySql,
  pruneOrphanEntities,
  isIngested,
  markIngested,
  setEmbedding,
  similarRuns,
  upsertEdges,
  upsertNodes,
} from "./store";

/**
 * The General Brain's KB namespace. Every other Brain indexes under `brain:<scope>`
 * (brainKbNamespace); none of them is a website, so all are hidden from site lists.
 */
export const BRAIN_KB_PROPERTY = "brain";

/** Beyond this many queued events new ones are dropped; history rows are recovered by backfill. */
const MAX_PENDING = 400;
const SIMILAR_K = 4;
const SIMILAR_MIN = 0.8;
const SEARCH_SETTLE_MS = 2500;
const FOLLOW_WINDOW_MS = 5 * 60_000;

interface SerialQueue {
  tail: Promise<unknown>;
  pending: number;
}

interface PendingSearch {
  q: string;
  scope: string;
  source: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Pending searches are keyed by Brain and source, so a KB search followed within the settle
 * window by a palette keystroke — or a search in another Brain — no longer overwrites it.
 * `last` chains consecutive searches into `follows`, per Brain.
 */
interface SearchState {
  pending: Map<string, PendingSearch>;
  last: Map<string, { id: string; at: number }>;
}

type BrainGlobal = typeof globalThis & {
  __brainIngestQueue?: SerialQueue;
  __brainEmbedQueue?: SerialQueue;
  __brainSearchV2?: SearchState;
};

const g = globalThis as BrainGlobal;

const queue = (name: "__brainIngestQueue" | "__brainEmbedQueue"): SerialQueue =>
  (g[name] ??= { tail: Promise.resolve(), pending: 0 });

/**
 * Run `task` after everything already queued. Resolves to null (never rejects) when the
 * task fails or the queue is full.
 */
const enqueue = <T>(q: SerialQueue, task: () => Promise<T>): Promise<T | null> => {
  if (q.pending >= MAX_PENDING) return Promise.resolve(null);
  q.pending++;
  const run = q.tail.then(task, task).then(
    (value) => value,
    () => null,
  );
  q.tail = run.finally(() => {
    q.pending--;
  });
  return run;
};

/**
 * Run `task` in the Brain's write queue, after everything already in it and before anything added
 * later. Unlike recording, it's never dropped when the queue is full, and the caller gets its result
 * or its error: deleting what a user asked to delete can't be skipped. Don't wait for this from
 * inside the queue itself, or it would wait for itself.
 */
export const inBrainQueue = <T>(task: () => Promise<T>): Promise<T> => {
  const q = queue("__brainIngestQueue");
  q.pending++;
  const run = q.tail.then(task, task);
  q.tail = run.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    q.pending--;
  });
  return run;
};

/** Whether the ingest queue has room — backfill waits instead of overflowing it. */
export const ingestBacklog = (): number => queue("__brainIngestQueue").pending;

/** How many embeddings are waiting (see waitForEmbedRoom). */
export const embedBacklog = (): number => queue("__brainEmbedQueue").pending;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait (up to `maxMs`) until the embedding queue has room. recordBrainEvent resolves once the
 * WRITE is done, and embeddings wait on the network, so a bulk writer that paced itself only
 * on writes ran the embed queue past MAX_PENDING and every embedding after that was dropped
 * for good. Bulk writers — backfills, the chat-memory import, the catch-up below — call this
 * before each event. Never throws.
 */
export async function waitForEmbedRoom(limit = 100, maxMs = 30_000): Promise<void> {
  const q = queue("__brainEmbedQueue");
  for (let waited = 0; q.pending > limit && waited < maxMs; waited += 100) await sleep(100);
}

/**
 * Resolves once every Brain write queued before this call has run. Forgetting waits on it, so
 * a save still in the queue cannot re-create the node a moment after the user deleted the
 * thing it remembers. Never rejects.
 */
export const whenIngestIdle = (): Promise<void> => inBrainQueue(async () => undefined);

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

const isRunKind = (kind: unknown): kind is BrainEvent["kind"] =>
  typeof kind === "string" && (BRAIN_RUN_KINDS as readonly string[]).includes(kind);

/** Which content edges a run node already has — decides whose `hits` a refresh may bump. */
async function runState(nodeId: string): Promise<{ exists: boolean; linked: Set<string> }> {
  const db = await brainDb();
  if (!db) return { exists: false, linked: new Set() };
  const node = await db.query("SELECT 1 FROM brain_nodes WHERE id = $1", [nodeId]);
  const edges = await db.query<{ target: string }>(
    "SELECT target FROM brain_edges WHERE source = $1 AND kind IN ('mentions','about')",
    [nodeId],
  );
  return { exists: node.rows.length > 0, linked: new Set(edges.rows.map((row) => row.target)) };
}

/** The write half of an event. Returns the run node id when something was written. */
/**
 * The user's "pause remembering" switch (Brain page). Read at most every few seconds so a
 * burst of tool calls costs one query, not one each.
 */
let pausedCache: { at: number; value: boolean } | null = null;
export const brainPaused = async (): Promise<boolean> => {
  if (pausedCache && Date.now() - pausedCache.at < 5000) return pausedCache.value;
  const value = await getBrainPref("paused").then((v) => v === true).catch(() => false);
  pausedCache = { at: Date.now(), value };
  return value;
};
export const forgetPausedCache = (): void => {
  pausedCache = null;
};

/** An event's topics, sites and pages, and the links to them. `seen`: whether it already pointed at one. */
function contentOf(nodeId: string, ev: BrainEvent, seen: (id: string) => boolean) {
  const scope = ev.scope ?? GENERAL_SCOPE;
  const at = ev.at;
  const fresh: NodeWrite[] = [];
  const known: NodeWrite[] = [];
  const edges: EdgeWrite[] = [];
  const siteNodes: NodeWrite[] = [];

  for (const ref of ev.entities ?? []) {
    const key = entityKey(ref.kind, ref.label);
    if (!key) continue;
    const id = nodeIdFor(ref.kind, key, scope);
    if (id === nodeId) continue;
    const node: NodeWrite = { id, scope, kind: ref.kind, label: ref.label || key, href: ref.href ?? null, at };
    // Only an entity this run did not already point at earns a hit on refresh.
    (seen(id) ? known : fresh).push(node);
    edges.push({ source: nodeId, target: id, kind: ref.edge ?? "mentions", weight: ref.weight, at });

    if (ref.kind === "page") {
      const host = hostOf(key);
      if (host) {
        const siteId = nodeIdFor("site", host, scope);
        siteNodes.push({ id: siteId, scope, kind: "site", label: host, href: `https://${host}`, at });
        edges.push({ source: id, target: siteId, kind: "within", at });
      }
    }
  }
  return { fresh, known, siteNodes, edges };
}

/** The links from an item to its own content, as clearRunEdges takes them. */
const contentEdges = (nodeId: string, edges: EdgeWrite[]) =>
  edges
    .filter((e) => e.source === nodeId && (e.kind === "mentions" || e.kind === "about"))
    .map((e) => ({ target: e.target, kind: e.kind }));

/**
 * Make an item's topics, sites and pages exactly this event's: what it no longer mentions goes, and
 * anything nothing else uses goes with it. It isn't a new visit, so nothing counts another hit.
 */
export async function replaceContent(nodeId: string, ev: BrainEvent): Promise<void> {
  const { fresh, known, siteNodes, edges } = contentOf(nodeId, ev, () => true);
  const dropped = await clearRunEdges(nodeId, contentEdges(nodeId, edges));
  await upsertNodes([...fresh, ...known, ...siteNodes], { countHit: false });
  await upsertEdges(edges, { grow: false });
  const kept = new Set(edges.map((e) => e.target));
  await pruneOrphanEntities(dropped.filter((id) => !kept.has(id)));
}

async function ingestNow(ev: BrainEvent): Promise<string | null> {
  if (!ev || !isRunKind(ev.kind) || !ev.sourceKey || !ev.label?.trim()) return null;
  if (!(await pg())) return null;
  // Nothing new lands in the old shared graph while it is being split into Brains.
  await ensureScopesMigrated();

  // A saved result can be deleted, or trimmed, between its save and now. Recording it then would
  // bring back what was deleted, with no result left to delete it by.
  const result = resultIdOf(ev);
  if (result && !(await stillSaved([result])).has(result)) return null;

  // Per-call-unique keys (each tool call, each settled search) can never recur, so recording
  // them in brain_ingested would only grow that table by a dead row per call, forever.
  const track = ev.track !== false;
  const already = track ? await isIngested(ev.sourceKey) : false;
  if (already && !ev.replace) return null;
  if (await brainPaused()) {
    // Paused means "do not remember this", not "remember it later": mark it handled so that
    // un-pausing does not offer to backfill exactly the stretch the user paused.
    if (track) await markIngested([ev.sourceKey]);
    return null;
  }

  const scope = ev.scope ?? GENERAL_SCOPE;
  const nodeId = nodeIdFor(ev.kind, ev.runKey || ev.sourceKey, scope);
  const at = ev.at;
  const state = await runState(nodeId);
  if (ev.refreshOnly && !state.exists) return null;
  let meta = ev.meta ?? {};
  if (result) {
    const item = state.exists ? await resultItem(nodeId) : null;
    const from = item ? await resultsOf(item) : [];
    // Reading history again only refreshes an item from the results it was made from. Any other
    // with the same lookup was saved while paused, or recorded before the user chose Forget.
    if (ev.refreshOnly && !from.includes(result)) return null;
    const saved = await stillSaved(from);
    meta = { ...meta, [FROM_RESULTS]: [...new Set([...from.filter((id) => saved.has(id)), result])] };
  }

  // A chat re-saves after every turn with a fresh history id; that is one conversation growing,
  // not the user coming back to it, so its hits only count once.
  const countRun = !already && !(ev.kind === "chat" && state.exists);

  const { fresh, known, siteNodes, edges } = contentOf(nodeId, ev, (id) => state.linked.has(id) || already);

  await upsertNodes(
    [
      {
        id: nodeId,
        scope,
        kind: ev.kind,
        label: clip(ev.label, 200),
        summary: ev.summary ? clip(ev.summary, 1500) : null,
        ref: ev.ref ?? null,
        href: ev.href ?? null,
        property: ev.property ?? null,
        // Its list of results is in here, so it's written with the text it goes with.
        meta,
        at,
      },
    ],
    // Only matters on conflict: a brand-new node starts at hits = 1 either way.
    { countHit: countRun },
  );
  // On a refresh, drop only the content edges this run no longer has. Edges it still has are
  // left to the upsert below, so a lookup repeated five times ends up with a stronger link to
  // its topic instead of one reset to the base weight every time.
  const dropped = ev.replace && state.exists ? await clearRunEdges(nodeId, contentEdges(nodeId, edges)) : [];
  await upsertNodes(fresh, { countHit: true });
  // Sites implied by a page are not counted as seen: the page is what the run touched.
  await upsertNodes([...known, ...siteNodes.filter((s) => !fresh.some((f) => f.id === s.id))], { countHit: false });

  const derivedId = ev.derivedFrom ? nodeIdFor(ev.derivedFrom.kind, ev.derivedFrom.key, scope) : null;
  if (derivedId && derivedId !== nodeId) {
    edges.push({ source: nodeId, target: derivedId, kind: "derived", at });
  }
  // Only a genuine new visit strengthens links. A chat re-saving after every turn is the same
  // conversation growing, and must not thicken its edges once per message.
  await upsertEdges(edges, { grow: countRun });
  // Only what this run stopped pointing at can have been orphaned by it.
  if (dropped.length) {
    const kept = new Set(edges.map((e) => e.target));
    await pruneOrphanEntities(dropped.filter((id) => !kept.has(id))).catch(() => 0);
  }
  // A chat's first turn runs its tools (and saves any note the user asked it to remember)
  // before the conversation is ever saved, so those could not link to it then. Link every one
  // recorded for this conversation now. DO NOTHING
  // on conflict: a chat re-saves after every turn and must not keep thickening the same edges.
  if (ev.kind === "chat" && typeof ev.meta?.query === "string" && ev.meta.query) {
    const db = await pg();
    await db
      ?.query(
        `INSERT INTO brain_edges (source, target, kind)
         SELECT n.id, $1, 'derived' FROM brain_nodes n
          WHERE n.kind IN ('tool','note') AND n.meta->>'conversationId' = $2 AND n.id <> $1 AND n.scope = $3
         ON CONFLICT (source, target, kind) DO NOTHING`,
        [nodeId, ev.meta.query, scope],
      )
      .catch(() => undefined);
  }
  if (track) await markIngested([ev.sourceKey]);
  return nodeId;
}

/**
 * What one pass of embedNow did: "embedded" (vector + passages), "keyword" (passages only, as
 * asked or with no key), "failed" (a key is set but the embeddings call failed: kept keyword-only),
 * "unchanged" (nothing to do), "skipped" (no usable summary, or the node is gone).
 */
type IndexOutcome = "embedded" | "keyword" | "failed" | "unchanged" | "skipped";

/**
 * The indexing half: the summary indexed into the Brain's KB namespace (brain:<scope>) so AI chat
 * can retrieve it, and — when the key gives a vector — the vector on the node and `similar` edges
 * to other runs. Skipped when the summary has not changed since it was last indexed.
 *
 * Without an embeddings key (a ChatGPT or Claude plan), with `keywordOnly` (unattended work), or
 * when the key is refused, the chunks are indexed WITHOUT vectors and found by keyword search
 * (lib/kb/retrieve); only the `similar` edges, which need a vector, are skipped. Returning
 * early without a key would keep a plan user's run summaries out of the namespace, and chat's
 * retrieval over it would find nothing. `indexedHash` marks text indexed either way,
 * `embeddedHash` text that also has its vector; embedMissing (asked first) fills the gap.
 */
async function embedNow(nodeId: string, ev: BrainEvent, opts: { keywordOnly?: boolean } = {}): Promise<IndexOutcome> {
  const db = await pg();
  if (!db) return "skipped";
  const summary = ev.summary?.trim() ?? "";
  const label = clip(ev.label, 200);
  const text = `${label}\n\n${summary}`;
  const hash = sha1(text);
  const { rows } = await db.query<{ h: string | null; k: string | null; has: boolean }>(
    "SELECT meta->>'embeddedHash' AS h, meta->>'indexedHash' AS k, embedding IS NOT NULL AS has FROM brain_nodes WHERE id = $1",
    [nodeId],
  );
  if (!rows[0]) return "skipped";
  const { h, k, has } = rows[0];
  if (h === hash && has) return "unchanged";
  const keyed = !opts.keywordOnly && !ev.keywordOnly && !spendHeld() && (await embeddingsConfigured().catch(() => false));
  // Already indexed for keyword search, and this pass may not add the vector: nothing to do.
  if (!keyed && (k === hash || h === hash)) return "unchanged";
  // The text changed. Drop the old vector and indexed text FIRST: an embed that then fails, or
  // cannot run (a summary now too short), leaves the node without one — which the next pass
  // re-indexes — instead of chat still retrieving what the run no longer says (the third-party
  // text an extractor upgrade removed, for one).
  if ((h && h !== hash) || (k && k !== hash) || (has && h !== hash)) {
    await db.query("UPDATE brain_nodes SET embedding = NULL, meta = meta - 'embeddedHash' - 'indexedHash' WHERE id = $1", [nodeId]);
    await db.query(`DELETE FROM kb_pages WHERE ${BRAIN_KB_SQL} AND url = $1`, [`brain://${nodeId}`]).catch(() => undefined);
  }
  // The same rule as INDEXABLE's SQL, so a node counted as waiting can always be indexed.
  if (!hasIndexableSummary(ev.summary)) return "skipped";

  const chunks = chunkMarkdown(summary, label);
  // Null: index for keyword search only (no key, the key refused, or an incomplete answer).
  const embedded = keyed ? (await embedForIndex([text, ...chunks.map((c) => `${c.headingPath}\n\n${c.content}`)])).vectors : null;
  const [nodeVector, ...chunkVectors] = embedded ?? [];
  // The embedding waited on the network. Meanwhile the item can have been forgotten, or rebuilt from
  // another result because the one this text came from was deleted. Saving this text now would let
  // AI chat find what was deleted, so it's checked, in the queue that deletes use too: nothing can be
  // deleted between the check and the writes.
  return inBrainQueue(async () => {
    if (!(await stillSays(nodeId, ev))) return "skipped";

    if (nodeVector) await setEmbedding(nodeId, nodeVector);
    await db.query("UPDATE brain_nodes SET meta = meta || $2::jsonb WHERE id = $1", [
      nodeId,
      JSON.stringify(nodeVector ? { embeddedHash: hash, indexedHash: hash } : { indexedHash: hash }),
    ]);

    // `similar` is symmetric; storing it one way round (smaller id first) keeps one edge per pair.
    const scope = ev.scope ?? GENERAL_SCOPE;
    const neighbours = nodeVector ? await similarRuns(nodeId, nodeVector, { k: SIMILAR_K, minSim: SIMILAR_MIN, scope }) : [];
    if (neighbours.length) {
      await upsertEdges(
        neighbours.map((n) => ({
          source: nodeId < n.id ? nodeId : n.id,
          target: nodeId < n.id ? n.id : nodeId,
          kind: "similar" as BrainEdgeKind,
          weight: n.sim,
        })),
      );
    }

    if (chunks.length) {
      await upsertPage({
        property: brainKbNamespace(scope),
        url: `brain://${nodeId}`,
        title: label,
        contentHash: hash,
        lastmod: ev.at ? Date.parse(ev.at) || null : null,
        etag: null,
        wordCount: summary.split(/\s+/).length,
        tokenCount: chunks.reduce((sum, c) => sum + c.tokenCount, 0),
        chunks: chunks.map((c, i) => ({ ...c, embedding: chunkVectors[i] ?? null })),
        sourceKind: ev.kind,
        sourceRef: nodeId,
        derivation: { method: "brain_summary", href: ev.href ?? null },
      });
    }
    return nodeVector ? "embedded" : keyed ? "failed" : "keyword";
  });
}

/** Whether an item is still there, and still says what this event says. */
async function stillSays(nodeId: string, ev: BrainEvent): Promise<boolean> {
  const db = await pg();
  const { rows } = (await db?.query<{ label: string; summary: string | null }>("SELECT label, summary FROM brain_nodes WHERE id = $1", [nodeId])) ?? { rows: [] };
  if (!rows[0]) return false;
  // Recording clips them (ingestNow). What's read back from the Brain (embedMissing) already was.
  const said = (stored: string | null, text: string | null | undefined, max: number) =>
    (stored ?? "") === (text ?? "") || (stored ?? "") === clip(text ?? "", max);
  return said(rows[0].label, ev.label, 200) && said(rows[0].summary, ev.summary, 1500);
}

/** Index an item's text again for keyword search, after it was rebuilt. Never spends the user's key. */
export const indexRebuilt = (nodeId: string, ev: BrainEvent): void => {
  void enqueue(queue("__brainEmbedQueue"), () => embedNow(nodeId, ev, { keywordOnly: true }));
};

/**
 * Fold one event into the graph. Returns immediately with a promise that resolves to the run
 * node id (or null) once the write half has run; it never rejects, so callers can drop it.
 */
export const recordBrainEvent = (ev: BrainEvent): Promise<string | null> => {
  try {
    // Read now, while the caller's withoutSpend mark is certainly in scope; the indexing half
    // runs later on the embed queue.
    const keywordOnly = ev?.keywordOnly === true || spendHeld();
    const written = enqueue(queue("__brainIngestQueue"), () => ingestNow(ev));
    void written.then((nodeId) => {
      if (nodeId) void enqueue(queue("__brainEmbedQueue"), () => embedNow(nodeId, ev, { keywordOnly }));
    });
    return written;
  } catch {
    return Promise.resolve(null);
  }
};

/**
 * Record an event worked out INSIDE the write queue, from what the database holds when its turn
 * comes. For an item made from several of the user's runs (lib/local/brain): its list of runs is
 * read from the item itself, and read any earlier, a Forget or a delete queued meanwhile would run
 * first and this would then bring back what it removed. `build` runs in the queue, so it must never
 * wait for the queue (recordBrainEvent, whenIngestIdle, inBrainQueue). Null from it records nothing.
 * Everything else is recordBrainEvent's: paused remembering, the ledger, indexing. Never rejects.
 */
export const recordBrainEventWith = (build: () => Promise<BrainEvent | null>): Promise<string | null> => {
  try {
    // Read now, while the caller's withoutSpend mark is certainly in scope (as recordBrainEvent).
    const held = spendHeld();
    let built: BrainEvent | null = null;
    const written = enqueue(queue("__brainIngestQueue"), async () => {
      built = await build();
      return built ? ingestNow(built) : null;
    });
    void written.then((nodeId) => {
      const ev = built as BrainEvent | null;
      if (nodeId && ev) void enqueue(queue("__brainEmbedQueue"), () => embedNow(nodeId, ev, { keywordOnly: held || ev.keywordOnly === true }));
    });
    return written;
  } catch {
    return Promise.resolve(null);
  }
};

/** One saved history row → the graph. Never throws. */
export const ingestHistoryRow = (
  row: BrainHistoryRow,
  opts: { refreshOnly?: boolean; keywordOnly?: boolean } = {},
): Promise<string | null> => {
  try {
    const ev = eventFromHistory(row);
    if (!ev) return Promise.resolve(null);
    return recordBrainEvent({
      ...ev,
      ...(opts.refreshOnly ? { refreshOnly: true } : {}),
      ...(opts.keywordOnly ? { keywordOnly: true } : {}),
    });
  } catch {
    return Promise.resolve(null);
  }
};

/** Run nodes that should be indexed: a real summary (store's hasIndexableSummary rule), not an entity. */
const INDEXABLE = `${indexableSummarySql()} AND kind <> ALL($1::text[])`;

type IndexRow = { id: string; kind: BrainNodeKind; label: string; summary: string; href: string | null; scope: string | null };
const eventOf = (r: IndexRow): BrainEvent =>
  ({ kind: r.kind, label: r.label, summary: r.summary, href: r.href, scope: r.scope ?? GENERAL_SCOPE }) as BrainEvent;

/**
 * Run summaries of one Brain (or every Brain) found by keywords only: indexable nodes without a
 * vector. What "Add meaning-based search" on the Brain page would embed, and what it says it costs.
 */
export async function countUnembedded(scope?: string): Promise<number> {
  const db = await pg();
  if (!db) return 0;
  const { rows } = await db
    .query<{ n: number }>(
      `SELECT count(*)::int AS n FROM brain_nodes
        WHERE embedding IS NULL AND ${INDEXABLE} AND ($2::text IS NULL OR scope = $2)`,
      [[...BRAIN_ENTITY_KINDS], scope ?? null],
    )
    .catch(() => ({ rows: [{ n: 0 }] }));
  return Number(rows[0]?.n) || 0;
}

/**
 * Give run nodes their vectors — the ones indexed for keyword search only (no key then, unattended
 * work, a refused key) or dropped by an overfull queue. Newest first, bounded, paced, one Brain
 * when `scope` is given; a no-op without an embeddings key. It SPENDS the key, so it runs only for
 * a user who asked (POST /api/brain/embed, behind the Brain page's confirm) — never on a page
 * load or a start. Never throws.
 */
export async function embedMissing(opts: { limit?: number; scope?: string } = {}): Promise<{ embedded: number; failed: number }> {
  let embedded = 0;
  let failed = 0;
  try {
    if (spendHeld() || !(await embeddingsConfigured())) return { embedded, failed };
    const db = await pg();
    if (!db) return { embedded, failed };
    const { rows } = await db.query<IndexRow>(
      `SELECT id, kind, label, summary, href, scope FROM brain_nodes
        WHERE embedding IS NULL AND ${INDEXABLE} AND ($3::text IS NULL OR scope = $3)
        ORDER BY last_seen_at DESC LIMIT $2`,
      [[...BRAIN_ENTITY_KINDS], opts.limit ?? 2000, opts.scope ?? null],
    );
    // In batches, stopping at the first batch whose embedding calls all failed: a revoked or
    // mistyped key must not cost a couple of thousand failing calls. A node that needs nothing
    // (gone meanwhile, already done) is not a failure, and does not stop the ones behind it.
    for (let i = 0; i < rows.length; i += 25) {
      const batch = rows.slice(i, i + 25);
      await waitForEmbedRoom(50);
      const outcomes = await Promise.all(batch.map((r) => enqueue(queue("__brainEmbedQueue"), () => embedNow(r.id, eventOf(r)))));
      const ok = outcomes.filter((o) => o === "embedded").length;
      const bad = outcomes.filter((o) => o === "failed").length;
      embedded += ok;
      failed += bad;
      if (bad && !ok) break;
    }
    return { embedded, failed };
  } catch {
    return { embedded, failed };
  }
}

/** Nodes indexed between two turns of the event loop by indexMissing. */
const INDEX_BATCH = 5;

/**
 * Index for keyword search the run nodes that never were: written by an older version without a key (when
 * indexing returned early), or dropped by an overfull queue. Free — no embeddings call, only the
 * local database — so it runs by itself, once per process, from ensureExtractorCurrent. Never throws.
 */
export async function indexMissing(limit = 2000): Promise<number> {
  try {
    const db = await pg();
    if (!db) return 0;
    const { rows } = await db.query<IndexRow>(
      `SELECT id, kind, label, summary, href, scope FROM brain_nodes
        WHERE embedding IS NULL AND ${INDEXABLE}
          AND NOT (meta ? 'indexedHash') AND NOT (meta ? 'embeddedHash')
        ORDER BY last_seen_at DESC LIMIT $2`,
      [[...BRAIN_ENTITY_KINDS], limit],
    );
    // Small batches, each followed by a turn of the event loop: PGlite runs on this thread, so a
    // 5,000-node Brain written in one go held every timer and request for seconds after an upgrade.
    for (let i = 0; i < rows.length; i += INDEX_BATCH) {
      await waitForEmbedRoom(50);
      await Promise.all(
        rows.slice(i, i + INDEX_BATCH).map((r) => enqueue(queue("__brainEmbedQueue"), () => embedNow(r.id, eventOf(r), { keywordOnly: true }))),
      );
      await new Promise((resolve) => setImmediate(resolve));
    }
    return rows.length;
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------------ searches */

const searchState = (): SearchState => (g.__brainSearchV2 ??= { pending: new Map(), last: new Map() });

const settleSearch = async (pending: { q: string; scope: string; source: string }): Promise<void> => {
  const term = normTerm(pending.q);
  if (!term || term.length < 3) return;
  const state = searchState();
  const id = nodeIdFor("search", term, pending.scope);
  const now = Date.now();
  const previous = state.last.get(pending.scope);
  state.last.set(pending.scope, { id, at: now });

  const nodeId = await recordBrainEvent({
    // Unique per settled search, so repeating a search counts as another hit.
    sourceKey: `search:${term}:${now}`,
    track: false,
    kind: "search",
    scope: pending.scope,
    runKey: term,
    label: clip(pending.q, 80),
    summary: null,
    href: null,
    meta: { source: pending.source },
    entities: [{ kind: "term", label: term, edge: "about" }],
    at: new Date(now).toISOString(),
  });
  if (nodeId && previous && previous.id !== id && now - previous.at <= FOLLOW_WINDOW_MS) {
    await enqueue(queue("__brainIngestQueue"), () =>
      upsertEdges([{ source: previous.id, target: id, kind: "follows" }]),
    );
  }
};

/**
 * Record a search once the user stops typing.
 *
 * The palette queries on every keystroke, so each call only replaces the pending query for its
 * Brain and source and restarts a 2.5s timer; just the settled query is recorded. Synchronous
 * and cheap — it can sit in front of a response without delaying it.
 *
 * `source` names where it was typed: "palette", "kb", or "trends:<tab>" for the trend panels.
 */
export const recordSearch = (q: string, opts: { scope: string; source: string }): void => {
  try {
    const query = String(q ?? "").trim();
    if (!query) return;
    const state = searchState();
    const scope = opts.scope ?? GENERAL_SCOPE;
    const key = `${opts.source}\u0000${scope}`;
    const existing = state.pending.get(key);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      const pending = state.pending.get(key);
      state.pending.delete(key);
      if (pending) void settleSearch(pending).catch(() => {});
    }, SEARCH_SETTLE_MS);
    // Never keep the process alive just to record a search.
    (timer as { unref?: () => void }).unref?.();
    state.pending.set(key, { q: query.slice(0, 200), scope, source: opts.source, timer });
  } catch {
    // Recording is best-effort.
  }
};

/* ------------------------------------------------------------------ trends and drafts */

/** Where an analysed trend came from, as the user would name it. */
const TREND_SOURCE: Record<string, string> = {
  trends: "Google Trends",
  news: "news",
  rss: "RSS",
  x: "X",
  youtube: "YouTube",
};

const xHandleOf = (page: string | null): string | null =>
  (page && /\/\/(?:www\.)?(?:x|twitter)\.com\/([a-z0-9_]{1,15})\/status\//i.exec(page)?.[1]) || null;

/**
 * What a trend node says: a trending search by its term, anything else only by where it was.
 * Shared with the one-time scrub of trends recorded before that rule (lib/brain/backfill).
 */
export function trendText(
  source: string | null | undefined,
  page: string | null,
  searchTerm: string | null,
): { label: string; summary: string } {
  if (searchTerm) {
    return {
      label: `Trending search: ${clip(searchTerm, 100)}`,
      summary: `Analysed the trending search "${clip(searchTerm, 100)}" for content ideas.`,
    };
  }
  const host = page ? hostOf(page) : null;
  const handle = xHandleOf(page);
  const sourceName = TREND_SOURCE[source ?? ""] ?? (handle ? "X" : null);
  const what = handle ? `post by @${handle}` : `item${host ? ` from ${host}` : ""}`;
  return {
    label: sourceName ? `Analysed ${sourceName} ${what}` : `Analysed an ${what}`,
    summary: `Analysed ${sourceName ? `${/^(?:[aeiou]|X$|RSS$)/i.test(sourceName) ? "an" : "a"} ${sourceName}` : "an"} ${
      handle ? `post by @${handle}` : "item"
    } for content ideas${
      page ? `: ${page}` : ""
    }.`,
  };
}

/**
 * An analysed trend item, in the Brain the user was working in. Fire-and-forget.
 *
 * A trending SEARCH (Google Trends) is a search term, kept like a keyword. Everything else — a
 * headline, a feed item, a post, a video title — is somebody else's words, so it is recorded
 * the way third-party tool results are: where it was (the link and its site) and a few
 * normalised topic words, never the text itself, and never the AI analysis written from it.
 */
export const recordTrend = (input: {
  scope: string;
  title: string;
  url?: string | null;
  source?: string | null;
  subtitle?: string | null;
  summary?: string | null;
  angles?: string[];
}): void => {
  try {
    const title = input.title?.trim();
    if (!title) return;
    const page = normUrl(input.url ?? "");
    const host = page ? hostOf(page) : null;
    const searchTerm = input.source === "trends" ? normTerm(title) : null;
    const key = page ?? searchTerm ?? normTerm(title);
    if (!key) return;
    const handle = xHandleOf(page);

    const entities = termEntities(title, 5);
    if (searchTerm) entities.unshift({ kind: "term", label: searchTerm, edge: "about" });
    if (page) {
      entities.push({ kind: "page", label: page, edge: "about", href: page });
      if (host) entities.push({ kind: "site", label: host, edge: "mentions", href: `https://${host}` });
    }
    if (handle) entities.push({ kind: "account", label: handle, edge: "about" });

    const { label, summary } = trendText(input.source, page, searchTerm);

    void recordBrainEvent({
      sourceKey: `trend:${input.scope}:${key}`,
      kind: "trend",
      scope: input.scope,
      runKey: key,
      label,
      summary,
      href: page ?? null,
      meta: { source: input.source ?? null },
      entities,
      replace: true,
    });
  } catch {
    // best-effort
  }
};

/* ------------------------------------------------------------------ AI tool calls */

/** What a tool call left behind, in the shape lib/ai/tools returns (kept structural to avoid a cycle). */
interface ToolSummaryLike {
  headline?: string;
  metrics?: { label?: string; value?: unknown }[];
  table?: { columns?: string[]; rows?: unknown[][] };
  sources?: { title?: string; url?: string }[];
  note?: string;
}

/**
 * What each tool's result table LISTS, and in which column. Declared, not inferred: guessing
 * from a cell's shape turned backlink anchors into topic hubs ("empty"), keywords like
 * "node.js" into sites, and internal-link paths into topics nothing else could ever match.
 * A tool not listed here contributes no result entities — only what it was asked about.
 */
const TOOL_TABLE: Record<string, { col: number; kind: "term" | "site" | "page" | "prompt" | "brandOrSite" }> = {
  keyword_research: { col: 0, kind: "term" },
  domain_keyword_gap: { col: 0, kind: "term" },
  backlinks_gap: { col: 0, kind: "site" },
  serp_analyzer: { col: 2, kind: "site" },
  ai_visibility: { col: 0, kind: "brandOrSite" },
  prompt_research: { col: 0, kind: "prompt" },
  gsc_strikers: { col: 0, kind: "term" },
  gsc_get_more_clicks: { col: 0, kind: "term" },
  gsc_search_trends: { col: 0, kind: "term" },
  gsc_cannibalization: { col: 0, kind: "term" },
  gsc_rank_higher: { col: 0, kind: "term" },
  gsc_metrics: { col: 0, kind: "term" },
  indexation: { col: 0, kind: "page" },
};

/**
 * Tools whose output is text written by someone else — a fetched page, search snippets, site
 * content, posts, an AI answer. Their words are NEVER stored: the brain is replayed into every
 * future chat's system prompt, so storing them would let any page the agent once read plant
 * instructions that come back days later looking like the user's own history. These tools
 * are remembered only as "what was asked" plus the addresses of what came back.
 */
const THIRD_PARTY_TEXT = new Set([
  "fetch_url",
  "web_search",
  "search_knowledge_base",
  "x_search",
  "x_account_posts",
  "serp_analyzer",
]);

/** Arguments worth treating as "what this call was about". */
const TOPIC_ARGS = ["keyword", "keywords", "query", "q", "seed", "topic", "brand"];
const SITE_ARGS = ["domain", "site", "target", "competitor", "competitors"];
const URL_ARGS = ["url", "urls", "page"];
/** List-valued arguments the model sometimes sends as one comma-joined string. */
const LIST_ARGS = new Set(["keywords", "competitors", "urls"]);

const DOMAIN_RE = /^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/i;

/**
 * Record one successful AI tool call — every lookup the agent makes for the user.
 * Fire-and-forget; the caller has already filtered out failures, hints and demo data.
 *
 * The node is keyed by tool + normalised arguments + the property the call ran against, so
 * asking for the same SERP twice is one node with two hits, while Search Console reports —
 * which take no arguments at all — still get one node per site instead of one site's numbers
 * silently overwriting another's.
 */
export const recordToolCall = (input: {
  name: string;
  label?: string | null;
  args: Record<string, unknown>;
  summary: ToolSummaryLike | null | undefined;
  conversationId?: string | null;
  /** The property the tool ran against (siteUrl, else the property label) — what it was ABOUT. */
  property?: string | null;
  /** The Brain the chat belongs to (ToolContext.scope). */
  scope: string;
}): void => {
  try {
    const name = String(input.name || "").trim();
    if (!name) return;
    const args = input.args && typeof input.args === "object" ? input.args : {};
    const flat = (key: string, v: unknown): string[] =>
      Array.isArray(v)
        ? v.flatMap((x) => flat(key, x))
        : typeof v === "string"
          ? LIST_ARGS.has(key)
            ? v.split(/[,\n]/)
            : [v]
          : typeof v === "number"
            ? [String(v)]
            : [];
    const pick = (keys: string[]) =>
      keys.flatMap((k) => flat(k, args[k])).map((x) => x.trim()).filter(Boolean);

    const property = input.property ? normProperty(input.property) : null;
    const propertySite = input.property ? propertyHost(input.property) : null;
    const entities: BrainEntityRef[] = [];
    const topics = pick(TOPIC_ARGS).slice(0, 6);
    for (const t of topics) {
      const term = normTerm(t);
      if (term) entities.push({ kind: "term", label: term, edge: "about" });
    }
    for (const raw of pick(SITE_ARGS).slice(0, 8)) {
      const host = hostOf(raw.includes("://") ? raw : `https://${raw.replace(/^sc-domain:/, "")}`);
      if (host) entities.push({ kind: "site", label: host, edge: "about", href: `https://${host}` });
    }
    for (const raw of pick(URL_ARGS).slice(0, 6)) {
      const url = normUrl(raw);
      if (url) entities.push({ kind: "page", label: url, edge: "about", href: url });
    }
    // A call that ran against the selected property (every Search Console report) is ABOUT it.
    if (propertySite && !entities.some((e) => e.kind === "site" && e.label === propertySite)) {
      entities.push({ kind: "site", label: propertySite, edge: "about", href: `https://${propertySite}` });
    }

    const summary = input.summary ?? {};
    const rows = Array.isArray(summary.table?.rows) ? summary.table!.rows!.slice(0, 12) : [];
    const spec = TOOL_TABLE[name];
    const listed: string[] = [];
    if (spec) {
      for (const row of rows) {
        const cell = Array.isArray(row) ? String(row[spec.col] ?? "").replace(/^[★☆*•\s]+/, "").trim() : "";
        if (!cell || cell.length > 160) continue;
        if (spec.kind === "term") {
          const term = normTerm(cell);
          if (term) {
            entities.push({ kind: "term", label: term, edge: "mentions" });
            listed.push(term);
          }
        } else if (spec.kind === "prompt") {
          const prompt = normPrompt(cell);
          if (prompt) {
            entities.push({ kind: "prompt", label: prompt, edge: "mentions" });
            listed.push(prompt);
          }
        } else if (spec.kind === "page") {
          const url = normUrl(cell);
          if (url) {
            entities.push({ kind: "page", label: url, edge: "mentions", href: url });
            listed.push(url);
          }
        } else {
          const host = DOMAIN_RE.test(cell) ? hostOf(`https://${cell}`) : null;
          if (host) {
            entities.push({ kind: "site", label: host, edge: "mentions", href: `https://${host}` });
            listed.push(host);
          } else if (spec.kind === "brandOrSite") {
            const brand = normTerm(cell);
            if (brand) {
              entities.push({ kind: "brand", label: brand, edge: "mentions" });
              listed.push(brand);
            }
          }
        }
      }
    }
    // Addresses of what came back are safe to keep; their text is not.
    for (const src of (summary.sources ?? []).slice(0, 6)) {
      const url = normUrl(src?.url ?? "");
      if (url) entities.push({ kind: "page", label: url, edge: "mentions", href: url });
    }

    // One edge per entity: a fetched page is both the argument ("about") and the returned
    // source ("mentions"); the first — the stronger — wins.
    const unique = new Map<string, BrainEntityRef>();
    for (const e of entities) {
      const k = `${e.kind}:${e.label}`;
      if (!unique.has(k)) unique.set(k, e);
    }
    entities.length = 0;
    entities.push(...unique.values());

    const sortedArgs = Object.keys(args)
      .sort()
      .map((k) => [k, args[k]]);
    const key = `${name}|${sha1(JSON.stringify({ p: property, a: sortedArgs }).toLowerCase()).slice(0, 16)}`;
    const toolLabel = input.label || name;
    const subject = topics[0] ?? entities.find((e) => e.edge === "about")?.label ?? "";
    const label = clip(`${toolLabel}${subject ? `: ${subject}` : ""}`, 120);

    const thirdParty = THIRD_PARTY_TEXT.has(name);
    const headline = String(summary.headline ?? "").replace(/\s+/g, " ").trim();
    const asked = [
      topics.length ? `about ${topics.slice(0, 3).join(", ")}` : "",
      pick(URL_ARGS).length ? `for ${pick(URL_ARGS).slice(0, 2).join(", ")}` : "",
      property ? `on ${property}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const lines = [
      `${toolLabel}${asked ? ` ${asked}` : ""}.`,
      // Our own numbers are fine to keep; somebody else's prose is not.
      !thirdParty && headline ? `Result: ${clip(headline, 220)}` : "",
      !thirdParty
        ? (summary.metrics ?? [])
            .slice(0, 8)
            .map((m) => `${String(m?.label ?? "").trim()}: ${String(m?.value ?? "").trim()}`)
            .filter((x) => x.length > 2)
            .join("; ")
        : "",
      listed.length ? `Found: ${listed.slice(0, 10).join(", ")}` : "",
      thirdParty && summary.sources?.length ? `${summary.sources.length} source(s) returned.` : "",
    ].filter(Boolean);

    void recordBrainEvent({
      // Unique per call, so repeating the same lookup counts as another hit on the same node.
      sourceKey: `tool:${key}:${Date.now()}`,
      kind: "tool",
      scope: input.scope,
      runKey: key,
      label,
      summary: clip(lines.join("\n"), 1200),
      href: null,
      property,
      meta: {
        tool: name,
        conversationId: input.conversationId ? String(input.conversationId) : null,
      },
      entities,
      // Later turns: the chat node already exists, so link now. On a chat's first turn the tools
      // run before the conversation is saved; ingestNow links those when the chat lands.
      derivedFrom: input.conversationId ? { kind: "chat", key: String(input.conversationId) } : null,
      replace: true,
      track: false,
    });
  } catch {
    // Recording is best-effort; the tool call itself already happened.
  }
};

/** A generated X Master draft, in the profile's own Brain. Fire-and-forget. */
export const recordDraft = (input: {
  property: string;
  text: string;
  title?: string | null;
  mode?: string | null;
  sourceUrl?: string | null;
  /** What the user asked it to be about ("What should it be about?"). */
  seed?: string | null;
}): void => {
  try {
    const text = input.text?.trim();
    if (!text) return;
    const hash = sha1(`${input.property}\n${text}`).slice(0, 16);
    const firstLine = text.split(/\n/).find((line) => line.trim()) ?? text;
    const entities = termEntities(text, 8);
    for (const url of urlsIn(text, 6)) entities.push({ kind: "page", label: url, edge: "mentions" });
    const source = normUrl(input.sourceUrl ?? "");
    if (source) entities.push({ kind: "page", label: source, edge: "about" });
    const about = normTerm(input.seed ?? "");
    if (about) entities.unshift({ kind: "term", label: about, edge: "about" });
    const handle = input.property.replace(/^x:@/, "");
    void recordBrainEvent({
      sourceKey: `draft:${hash}`,
      kind: "draft",
      scope: brainScopeOf(input.property),
      runKey: hash,
      label: clip(firstLine, 100),
      summary: clip(text, 1500),
      href: handle ? `/ai/x-master/${encodeURIComponent(handle)}/compose` : null,
      property: input.property,
      meta: { mode: input.mode ?? null, title: input.title ?? null },
      entities,
      // A draft written from an analysed trend links back to it; dropped if no such node.
      derivedFrom: source ? { kind: "trend", key: source } : null,
    });
  } catch {
    // best-effort
  }
};
