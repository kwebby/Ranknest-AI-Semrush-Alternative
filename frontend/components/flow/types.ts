import type { Node, NodeProps } from "@xyflow/react";

/**
 * Everything a Flow canvas node can carry.
 *
 * One data bag covers both the AI nodes (content / social / research / outline /
 * note) and the whiteboard nodes (shape / text / sticky / icon / draw / image),
 * because they live in the same React Flow node array and are persisted together.
 */

export type NodeKind =
  | "content"
  | "social"
  | "research"
  | "outline"
  | "note"
  | "shape"
  | "text"
  | "sticky"
  | "icon"
  | "draw"
  | "image";

export type NodeStatus = "running" | "ready" | "error";

export type Depth = "deep" | "quick";

export type ShapeType =
  | "rect"
  | "rounded"
  | "ellipse"
  | "triangle"
  | "diamond"
  | "star"
  | "hexagon"
  | "arrow"
  | "line"
  | "heart";

export interface ResearchSource {
  url: string;
  title: string;
}

export interface ResearchDigest {
  sources: ResearchSource[];
  aiTakes: { engine: string; text: string }[];
  entities: string[];
  commonHeadings: string[];
  gaps: string[];
  questions?: string[];
  /** Terms the SERP leaders use, with how often they use them. */
  targetTerms?: { term: string; recommended: number; weight: number }[];
  wordTarget?: number;
  headingTarget?: number;
}

export interface OutlineSection {
  heading: string;
  guidance: string;
}

export interface NodeScore {
  overall: number;
  notes: string[];
}

export type FactVerdict = "supported" | "contradicted" | "unverified";

export interface FactClaim {
  claim: string;
  verdict: FactVerdict;
  confidence: number;
  evidence?: string;
  source?: string;
}

export interface FactReport {
  claims: FactClaim[];
}

export interface InternalLink {
  url: string;
  title: string;
  snippet: string;
  similarity: number;
}

export interface BrandFormat {
  id: string;
  name: string;
  type: string;
}

export type FlowNodeData = {
  kind: NodeKind;
  title?: string;
  topic?: string;
  text?: string;
  markdown?: string;
  status?: NodeStatus;
  phase?: string;
  error?: string;
  depth?: Depth;

  digest?: ResearchDigest;
  sections?: OutlineSection[];
  score?: NodeScore;
  factReport?: FactReport;
  links?: string[];

  formatId?: string;
  formatName?: string;
  platform?: string;
  contentType?: string;
  jobId?: string;
  /** Bumped when the full-screen editor closes, to remount the inline editor. */
  rev?: number;

  w?: number;
  h?: number;

  /* whiteboard */
  shapeType?: ShapeType;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  color?: string;
  fontSize?: number;
  bold?: boolean;
  align?: "left" | "center" | "right";
  icon?: string;
  emoji?: string;
  points?: { x: number; y: number }[];
  url?: string;

  /* a social post's image (components/flow/PostImage; lib/flow/socialImages PostImage) */
  image?: import("@/lib/flow/socialImages").PostImage;
  imageJob?: import("./PostImage").ImageJobState;
  /** Bumped when "All socials" finishes, so the document shows its "Images for posts" button. */
  postsAt?: number;
  /** A generated post's cell in its document's grid, and where the grid last put it (lib/flow/layout). */
  slot?: number;
  placedAt?: { x: number; y: number };
} & Record<string, unknown>;

export type FlowNode = Node<FlowNodeData>;
export type FlowNodeProps = NodeProps<FlowNode>;

export interface FlowSummary {
  id: string;
  seq: number;
  name: string;
  property: string | null;
  nodeCount: number;
  updatedAt?: string;
}

/** A background job on /api/flow/job — research, generate, repurpose or factcheck. */
export interface JobState<T = unknown> {
  status: "running" | "done" | "error";
  phase?: string;
  error?: string;
  result?: T;
}

export interface GenerateResult {
  title: string;
  markdown: string;
  links?: string[];
  formatId?: string;
  formatName?: string;
  platform?: string;
  contentType?: string;
  digest?: ResearchDigest;
}
