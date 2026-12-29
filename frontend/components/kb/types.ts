/** What the Knowledge Base routes answer (/api/kb, /api/kb/properties, /pages, /search and /sync). */

export interface KbSummary {
  pages: number;
  chunks: number;
  tokens: number;
  lastSync: string | null;
  /** False when Postgres is missing — the build buttons disable. */
  configured?: boolean;
  /** False without an OpenAI/OpenRouter key: pages are indexed for keyword search only. */
  semantic?: boolean;
  /** The key a sync with embeddings spends, as the user knows it. */
  embeddingsVia?: "OpenAI" | "OpenRouter" | null;
  /** Passages indexed without a vector: a sync with a key gives them one. */
  unembedded?: number;
}

export interface KbPropertySummary {
  property: string;
  pages: number;
  chunks: number;
  tokens: number;
  lastSync: string | null;
}

export interface KbPage {
  url: string;
  title: string | null;
  chunkCount: number;
  wordCount: number;
  tokenCount: number;
  fetchedAt: string;
}

export interface KbHit {
  url: string;
  /** e.g. "Guides › Email marketing › Deliverability". */
  headingPath?: string;
  similarity: number;
  content: string;
}

export interface KbJob {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  property: string;
  startedAt: number;
  result?: {
    added: number;
    updated: number;
    skipped: number;
    removed: number;
    chunks: number;
    embedded?: number;
    keywordOnly?: number;
    search?: "hybrid" | "keyword";
    embedError?: string;
  };
  error?: string;
}

export interface KbSyncOptions {
  force?: boolean;
  extraUrls?: string[];
  sitemaps?: string[];
  /** Skip sitemap/GSC auto-discovery and only crawl the URLs supplied. */
  sourcesOnly?: boolean;
  max?: number;
}
