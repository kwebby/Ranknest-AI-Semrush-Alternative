/**
 * Server-side types for AI Flow — the infinite-canvas content studio.
 *
 * These mirror (but are deliberately independent of) the canvas types in
 * components/flow/types.ts: the client models a React Flow node, the server only ever
 * sees the JSONB blob it stores and the payloads its jobs produce. Keeping them apart
 * means the server bundle never pulls in @xyflow/react.
 *
 * One wrinkle worth knowing: the research digest the SERVER produces carries
 * `aiTakes: { engine, summary }`, while the canvas type declares `{ engine, text }`.
 * Every prompt builder here reads `.summary`, so that is what is preserved.
 *
 * Server-only.
 */

/** Canvas nodes/edges round-trip through JSONB untouched — the server never reads them. */
export type FlowNodeRecord = Record<string, unknown>;
export type FlowEdgeRecord = Record<string, unknown>;

export interface FlowViewport {
  x: number;
  y: number;
  zoom: number;
}

/** A saved canvas, as stored in the `flows` table. */
export interface FlowRecord {
  id: string;
  /** Short human-friendly id shown in the UI and used by /flow/[seq]. */
  seq: number;
  name: string;
  property: string | null;
  nodes: FlowNodeRecord[];
  edges: FlowEdgeRecord[];
  viewport: FlowViewport | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** The list-view projection — nodes are counted in SQL rather than shipped. */
export interface FlowSummary {
  id: string;
  seq: number;
  name: string;
  property: string | null;
  nodeCount: number;
  updatedAt: string | null;
}

export interface FlowSaveInput {
  id: string;
  name?: string | null;
  /** Moves the document to this property: only what the user picked (components/flow/autosave.ts). */
  property?: string | null;
  /** Files the document under this property only if it has none; never moves one that has. */
  defaultProperty?: string | null;
  nodes: FlowNodeRecord[];
  edges: FlowEdgeRecord[];
  viewport?: FlowViewport | null;
  /**
   * The `data.ver` of every node the canvas last synced (lib/flow/merge.ts): a stored node missing
   * from `nodes` is deleted only when the canvas saw that version of it. Absent (an older canvas):
   * missing means deleted.
   */
  known?: Record<string, number> | null;
}

/* ------------------------------------------------------------------ research */

/**
 * quick: 5 results, 3 read, one AI engine; deep: 10 results, all read, three engines (AI Flow's
 * canvas offers these two). full: the top 20 results, every one read with crawl4ai when the sidecar
 * runs, and four AI engines — AI chat's write_content and content_brief.
 */
export type Depth = "deep" | "quick" | "full";

/** One SERP competitor. `_content` is scratch — it never leaves the research step. */
export interface ResearchSource {
  rank: number;
  title: string;
  url: string;
  snippet: string;
  headings?: string[];
  wordCount?: number;
  /** Who read the page: crawl4ai (rendered, main content) or a plain fetch. Absent: not read. */
  renderer?: "crawl4ai" | "direct";
  /** Its place among the pages Google AI Mode's answer cites, when it cites it. */
  aiModePosition?: number;
  _content?: string;
}

export interface AiTake {
  engine: string;
  summary: string;
  /** The sites the answer cites, in its order (Google AI Mode). */
  cites?: string[];
}

/** A term the SERP leaders use, with how often (`weight`) and a per-piece target. */
export interface TargetTerm {
  term: string;
  recommended: number;
  weight: number;
}

export interface ResearchDigest {
  topic: string;
  depth: Depth;
  sources: ResearchSource[];
  aiTakes: AiTake[];
  commonHeadings: string[];
  entities: string[];
  questions: string[];
  gaps: string[];
  targetTerms: TargetTerm[];
  /** Median competitor word / H2 count, used as the brief's targets. */
  wordTarget: number;
  headingTarget: number;
  asOf: string;
  /** Where the results came from: DataForSEO's Google SERP, or the free web search. Absent on older digests. */
  serp?: "dataforseo" | "web";
  /** What read the pages: crawl4ai when the sidecar was running, else plain fetches. Absent on older digests. */
  reader?: "crawl4ai" | "direct";
  /**
   * Pages Google AI Mode cites that are not among `sources` (the SERP), read like them: the pages
   * Google's own AI trusts for the topic. Absent when AI Mode was not asked (and on older digests).
   */
  aiModeSources?: ResearchSource[];
  /** USD DataForSEO reported for this research's paid calls (absent when nothing was paid for). */
  cost?: number;
  /** How many paid calls were made, and how many of them reported no cost (their price is missing from `cost`). */
  costCalls?: number;
  costUnreported?: number;
}

/* ------------------------------------------------------------------ generate */

export interface InternalLinkTarget {
  url: string;
  title: string;
}

/** A link the model actually used, resolved back to one of the offered URLs. */
export interface UsedLink {
  url: string;
  anchor: string;
}

export interface GenerateInput {
  property: string | null;
  /** The raw user request ("write me a post about …"), used when topic is absent. */
  request: string;
  topic?: string;
  formatId?: string;
  contentType?: string;
  depth?: Depth;
  digest?: ResearchDigest | null;
  /** Text harvested from the nodes wired into this one. */
  context?: string;
  /**
   * The user agreed to the research card (researchSpend): research may spend DataForSEO. Absent:
   * free web results only — nothing spends unasked.
   */
  paidResearch?: boolean;
  onProgress?: ProgressFn;
}

export interface GenerateResult {
  title: string;
  markdown: string;
  contentType: string;
  formatId: string;
  formatName: string;
  platform?: string;
  links: UsedLink[];
  digest: ResearchDigest | null;
}

/**
 * A one-off repurpose target posted by the client — structurally the SocialFormat
 * from components/flow/social.tsx, which owns the skeleton copy.
 */
export interface RepurposeTarget {
  id: string;
  name: string;
  platform: string;
  skeleton: string;
}

export interface RepurposeInput {
  property: string | null;
  source: string;
  formatId?: string;
  platform?: string;
  /** When present it wins over formatId/platform and its skeleton drives the prompt. */
  target?: RepurposeTarget | null;
}

/* ------------------------------------------------------------------- outline */

export interface OutlineInput {
  property: string | null;
  topic: string;
  digest?: ResearchDigest | null;
}

export interface OutlineSection {
  heading: string;
  guidance: string;
}

export interface OutlineResult {
  topic: string;
  sections: OutlineSection[];
}

/* ----------------------------------------------------------------- factcheck */

export type FactVerdict = "supported" | "contradicted" | "unverified";

export interface FactClaim {
  claim: string;
  verdict: FactVerdict;
  confidence: number;
  evidence: string;
  source?: string;
}

export interface FactReport {
  claims: FactClaim[];
  checked: number;
}

/* ---------------------------------------------------------------------- jobs */

/** Progress callback handed to every long-running flow task. */
export type ProgressFn = (phase: string, done: number, total: number) => void;

export type FlowJobKind = "research" | "generate" | "repurpose" | "outline" | "factcheck";

export type FlowJobStatus = "running" | "done" | "error";

export interface FlowJob<T = unknown> {
  id: string;
  kind: FlowJobKind;
  /** The canvas node waiting on this job, so the client can route the result back. */
  nodeId: string | null;
  status: FlowJobStatus;
  phase: string;
  done: number;
  total: number;
  startedAt: number;
  finishedAt?: number;
  result?: T;
  error?: string;
}
