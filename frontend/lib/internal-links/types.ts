/**
 * Internal-link graph types.
 *
 * Pure types — safe to import on client or server.
 */

export type IlSource = "gsc" | "kb" | "sitemap";

/** Where a link sits on the page: in the article body, or in nav/footer chrome. */
export type IlPlacement = "content" | "boilerplate";

export interface IlPage {
  url: string;
  title: string;
  indexed: boolean;
  /** Inbound links from page bodies (nav/footer links excluded). */
  inlinksContextual: number;
  outlinks: number;
  /** Internal PageRank, 0–100. */
  authority: number;
  /** Indexed but nothing links to it in-content. */
  isOrphan: boolean;
  words?: number;
  topQuery?: string;
}

export interface IlEdge {
  source: string;
  target: string;
  anchor: string;
  placement: IlPlacement;
  rel?: string;
}

export interface IlSuggestion {
  sourceUrl: string;
  targetUrl: string;
  /** "inlink" = add a link TO the target from the source. */
  direction: "inlink" | "outlink";
  anchor: string;
  /** 0–1 match strength. */
  score: number;
  /** The sentence on the source page that motivated the suggestion. */
  context: string;
}

export interface IlStats {
  pages: number;
  indexedPages: number;
  /** In-content links only. */
  contextualLinks: number;
  orphans: number;
  avgInlinks: number;
  opportunities: number;
  /** Indexed, not orphaned, but under the weak-link threshold. */
  weakPages: number;
}

export interface IlMap {
  property: string;
  generatedAt: string;
  /** True for the built-in sample dataset shown before a real run. */
  demo?: boolean;
  stats: IlStats;
  pages: IlPage[];
  edges: IlEdge[];
  suggestions: IlSuggestion[];
}
