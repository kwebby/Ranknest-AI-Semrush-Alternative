/**
 * The Brain — one connected graph over everything the user does in RanknestAI.
 *
 * Every tool run already funnels through `saveHistory()` (keyword research, SERP, backlinks,
 * competitor, audit, AI visibility, brand performance, prompt research, AI responses,
 * llms.txt and every AI chat turn). The brain hangs off that single choke point, plus a few
 * events that never reach history (searches, analysed trends, X Master drafts), and turns
 * each one into:
 *
 *   - a RUN node for the thing that happened, and
 *   - ENTITY nodes for what it was about — keywords, sites, pages, prompts, brands.
 *
 * Entity ids are deterministic (`term:ai seo`, `site:kelmio.example`), so the same keyword seen
 * by Keyword Research and mentioned in a chat is ONE node with two edges. Those shared
 * entities are the hubs that turn a list of runs into something that looks and behaves like
 * a brain.
 *
 * Each connected property has its own Brain (a SCOPE, see ./scope): the ids above are scoped,
 * so a keyword researched for two sites is two nodes, one in each Brain.
 *
 * Pure types — safe on client and server.
 */

import type { HistoryTool } from "@/lib/history/types";

/**
 * A run node's kind is the tool that produced it.
 *
 * `tool` is every call an AI agent makes on the user's behalf — keyword lookups, SERP checks,
 * page fetches, web and X searches, Search Console reports — recorded from the one place they
 * all run (lib/ai/tools/registry.ts runTool). A chat that used tools links to each of them.
 *
 * X Master: `draft` (generated, saved, scheduled and posted drafts), `xidea` (idea runs and
 * saved ideas), `xsource` (accounts indexed, sources and samples added, images made) and
 * `xsetup` (the profile, tracked accounts, trackers).
 *
 * Elsewhere: `carousel`, `thumb`, `flow` (AI Flow documents), `planner` (one Planner page — a
 * month, week or day — with the user's notes on it), `ilinks` (internal-link maps), `kbsync`
 * (knowledge-base crawls), `brandvoice` (Brand Voice builds), `report` (Search Console and
 * Analytics reports), and `note` — something the user asked AI chat to remember.
 *
 * `local`: the Local Business section (lib/local/brain): one item per business and per kind of work
 * (map grid, spot check, nearby search, competitor profiles, keyword gaps, AI check, reviews), and one
 * for the business itself.
 */
export type BrainRunKind =
  | HistoryTool
  | "search"
  | "trend"
  | "draft"
  | "tool"
  | "xidea"
  | "xsource"
  | "xsetup"
  | "carousel"
  | "thumb"
  | "flow"
  | "planner"
  | "ilinks"
  | "kbsync"
  | "brandvoice"
  | "report"
  | "note"
  | "local";

/** Things runs are ABOUT. These are the shared hubs. `account` is an X account (@handle). */
export type BrainEntityKind = "term" | "site" | "page" | "prompt" | "brand" | "property" | "account";

export type BrainNodeKind = BrainRunKind | BrainEntityKind;

export const BRAIN_RUN_KINDS: readonly BrainRunKind[] = [
  "keyword",
  "serp",
  "backlinks",
  "domain",
  "audit",
  "aivis",
  "brandperf",
  "promptresearch",
  "airesponses",
  "llms",
  "chat",
  "search",
  "trend",
  "draft",
  "tool",
  "xidea",
  "xsource",
  "xsetup",
  "carousel",
  "thumb",
  "flow",
  "planner",
  "ilinks",
  "kbsync",
  "brandvoice",
  "report",
  "note",
  "local",
] as const;

export const BRAIN_ENTITY_KINDS: readonly BrainEntityKind[] = [
  "term",
  "site",
  "page",
  "prompt",
  "brand",
  "property",
  "account",
] as const;

/**
 * Why two nodes are connected.
 *   mentions  run → entity it contains (a keyword report → each keyword it returned)
 *   about     run → the entity it was run FOR (a SERP run → its query term)
 *   similar   node ↔ node, semantic neighbours by embedding
 *   derived   run → run it came from (a draft → the trend it was written from)
 *   within    page → site it belongs to; site → property
 *   follows   search → search, consecutive refinements in one session
 */
export type BrainEdgeKind = "mentions" | "about" | "similar" | "derived" | "within" | "follows";

/** A node as the client sees it. */
export interface BrainNode {
  id: string;
  /** The Brain it belongs to ("" = General). See ./scope. */
  scope: string;
  kind: BrainNodeKind;
  label: string;
  summary: string | null;
  /** Where clicking "Open" goes — a tool page, a history entry, an external URL. */
  href: string | null;
  /** What the run was about when that is a site (a competitor audit's target) — not its Brain. */
  property: string | null;
  /** Importance, >= 0. Grows with hits and degree; the UI sizes nodes by it. */
  weight: number;
  /** How many times this node has been seen. */
  hits: number;
  /** Number of edges touching it within the returned graph. */
  degree: number;
  createdAt: string;
  lastSeenAt: string;
}

export interface BrainEdge {
  source: string;
  target: string;
  kind: BrainEdgeKind;
  weight: number;
  createdAt: string;
}

export interface BrainStats {
  nodes: number;
  edges: number;
  byKind: Partial<Record<BrainNodeKind, number>>;
  /** Nodes first created in the last 24 hours. */
  addedToday: number;
  lastActivity: string | null;
  /** Whether an embeddings key is configured — without it there are no `similar` edges and no semantic search. */
  embeddings: boolean;
  /** History rows not yet folded into the graph. > 0 means a backfill has work to do. */
  pendingBackfill: number;
  /**
   * Run summaries of this Brain found by keywords only (kept without a vector: no key then, or
   * written by unattended work). With a key, "Add meaning-based search" (it asks first) embeds them.
   */
  unembedded?: number;
  /** The key "Add meaning-based search" spends ("OpenAI" / "OpenRouter"), for its confirm. */
  embeddingsVia?: "OpenAI" | "OpenRouter" | null;
}

export interface BrainGraph {
  nodes: BrainNode[];
  edges: BrainEdge[];
  stats: BrainStats;
  /**
   * ISO timestamp of the newest node/edge in this payload. Pass it back as `since` to get only
   * what grew afterwards — the UI polls with it to animate new growth in place.
   */
  cursor: string | null;
  /** True when the graph was capped to `limit` nodes; the heaviest nodes are kept. */
  truncated: boolean;
  /**
   * On a `since` read: what disappeared after the cursor — nodes forgotten or pruned, edges a
   * refreshed run no longer has. Without it a live view keeps drawing things the stats no
   * longer count.
   */
  removed?: { nodes: string[]; edges: { source: string; target: string; kind: BrainEdgeKind }[] };
}

export interface BrainNeighbor extends BrainNode {
  edgeKind: BrainEdgeKind;
  direction: "in" | "out";
  edgeWeight: number;
}

export interface BrainNodeDetail extends BrainNode {
  meta: Record<string, unknown>;
  neighbors: BrainNeighbor[];
}

export interface BrainSearchHit {
  node: BrainNode;
  score: number;
  via: "semantic" | "lexical" | "both";
  snippet: string | null;
}

/** An entity a run points at. */
export interface BrainEntityRef {
  kind: BrainEntityKind;
  label: string;
  edge?: BrainEdgeKind;
  weight?: number;
  href?: string | null;
}

/**
 * One thing that happened, ready to fold into the graph.
 *
 * `sourceKey` makes ingestion idempotent: the same key is never counted twice, so a backfill
 * can be re-run and a chat that re-saves after every turn updates its node instead of piling up.
 */
export interface BrainEvent {
  sourceKey: string;
  kind: BrainRunKind;
  /**
   * The Brain this belongs to — from ./scope's brainScopeOf, never a raw property. Omitted or
   * "" files it under General. Every node the event writes (run and entities) lives in it.
   */
  scope?: string;
  /**
   * The scope-free key of the run node; the id becomes scopedId(scope, kind, runKey).
   * Defaults to the sourceKey.
   */
  runKey?: string;
  label: string;
  /** The text that gets embedded and indexed into the KB so AI chat can retrieve it. */
  summary?: string | null;
  ref?: string | null;
  href?: string | null;
  property?: string | null;
  meta?: Record<string, unknown>;
  entities?: BrainEntityRef[];
  /** Another run in the SAME Brain this one came from, as `{ kind, key }` (scope-free). */
  derivedFrom?: { kind: BrainRunKind; key: string } | null;
  /** When it happened. Defaults to now. Backfill passes the history row's created_at. */
  at?: string;
  /**
   * When true, re-ingesting the same sourceKey refreshes the node and its entities (a chat that
   * grew by a turn). When false (default), a second ingest of the same key is a no-op.
   */
  replace?: boolean;
  /**
   * Only refresh a run node that already exists; never create one. Re-reading history with a
   * newer extractor uses it, so a run the user forgot (or saved while remembering was paused,
   * or a whole Brain they forgot) is not brought back.
   */
  refreshOnly?: boolean;
  /**
   * false for events whose sourceKey is unique per occurrence (each tool call, each settled
   * search): they can never be re-ingested, so they are not recorded in brain_ingested.
   */
  track?: boolean;
  /**
   * Index the summary for keyword search only, never calling the embeddings API — for work nobody
   * is there to ask about (backfills, catch-ups, scheduled runs). Also implied inside withoutSpend
   * (lib/ai/no-spend). The vector comes with the user's asked backfill (ingest embedMissing).
   */
  keywordOnly?: boolean;
}

export interface BrainGraphQuery {
  /** The Brain to read. "" (default) is General. */
  scope?: string;
  kinds?: BrainNodeKind[];
  q?: string;
  /** Cap on nodes returned. Default 600, hard max 3000. */
  limit?: number;
  /** ISO timestamp — only nodes/edges created or re-seen after it. */
  since?: string;
}


export interface BrainBackfillResult {
  processed: number;
  skipped: number;
  remaining: number;
  done: boolean;
  /** Another batch was already running; nothing was done, and that is not being stuck. */
  busy?: boolean;
}
