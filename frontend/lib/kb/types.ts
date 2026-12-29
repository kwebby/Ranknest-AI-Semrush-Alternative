/**
 * Shared types for the site Knowledge Base — the per-property RAG index that
 * powers /api/kb/* and every "answer from my own site" feature (AI chat,
 * autolink suggestions, flow writing).
 *
 * The store is Postgres (PGlite + pgvector): a `kb_pages` row
 * per URL and N `kb_chunks` rows per page, each chunk carrying a 1536-dim
 * embedding plus a generated `fts` tsvector so retrieval can fuse both signals.
 *
 * Server-only.
 */

/** A markdown slice ready to embed. `headingPath` is "Title › H1 › H2 › H3". */
export interface KbChunk {
  headingPath: string;
  content: string;
  tokenCount: number;
  chunkIndex: number;
}

export interface KbChunkWithEmbedding extends KbChunk {
  /** Null when there is no embeddings key: the chunk is found by keyword search only (lib/kb/retrieve). */
  embedding: number[] | null;
}

/** Everything needed to (re)write one page and its chunks in a single transaction. */
export interface KbPageUpsert {
  property: string;
  url: string;
  title: string;
  contentHash: string;
  /** Sitemap <lastmod> as epoch ms, or null when the sitemap didn't say. */
  lastmod: number | null;
  etag: string | null;
  wordCount: number;
  tokenCount: number;
  chunks: KbChunkWithEmbedding[];
  /**
   * What this row IS — `url` (a crawled page, the default) or `tweet`/`thread`/`profile`/
   * `image`/`video`/`audio`/`pdf`/`doc`/`text`/`generated` for X Master's sources. Denormalised
   * onto chunks too, so retrieval can filter by kind without a join.
   */
  sourceKind?: string;
  /** Provider-native id (a tweet id, an asset sha256) for round-tripping back to the source. */
  sourceRef?: string | null;
  /** How the text was produced, e.g. {"method":"vlm_caption","model":"gpt-5-nano"} — so the
   *  corpus can be re-captioned later without guessing which model wrote which caption. */
  derivation?: Record<string, unknown> | null;
}

/** The cheap "do I already have this?" projection the sync loop diffs against. */
export interface KbKnownPage {
  id: string;
  url: string;
  contentHash: string | null;
  lastmod: number | null;
}

export interface KbStats {
  pages: number;
  chunks: number;
  tokens: number;
  lastSync: string | null;
  /** Chunks kept without a vector (no embeddings key when they were indexed): keyword search only. */
  unembedded?: number;
}

export interface KbPropertyStats extends KbStats {
  property: string;
}

export interface KbPageSummary {
  url: string;
  title: string | null;
  chunkCount: number;
  wordCount: number;
  tokenCount: number;
  fetchedAt: string;
}

/** One retrieved chunk. `score` is the RRF fusion score, `similarity` cosine. */
export interface KbSearchHit {
  id: string;
  url: string;
  headingPath: string;
  content: string;
  similarity: number;
  score: number;
}

export interface KbSearchOptions {
  /** How many hits to return (default 6). */
  k?: number;
  /** Drop hits below this cosine similarity unless lexical search also matched (default 0.15). */
  floor?: number;
  /**
   * Skip sources already consumed by a draft. Used for MATERIAL retrieval so asking twice does
   * not return the same chunks and produce the same post; voice retrieval leaves it off,
   * because style does not get used up.
   */
  excludeUsed?: boolean;
  /** Skip these `source_kind` values, e.g. ["generated"] to avoid feeding output back in. */
  excludeKinds?: string[];
  /**
   * Skip these pages (any spelling: http/https, www or not, trailing slash or not), inside the search
   * itself — so a long page that is excluded anyway cannot fill the whole pool (the auto-linker's
   * own article: a 73-chunk hub took every slot and the rest of the site was never offered).
   */
  excludeUrls?: string[];
  /**
   * Throw a KbSearchError instead of answering [] when the search could not run (the database
   * down, the query failed) — for a caller that tells the user why nothing matched. Off by
   * default: most callers only want "some context or none". No embeddings key is not a failure:
   * the search runs on keywords alone.
   */
  strict?: boolean;
  /** Filled in by the search: whether meaning (vectors) took part, and why not when a key failed. */
  report?: KbSearchReport;
  /**
   * The user typed this in a search box: honour websearch syntax ("quoted phrase", -word) when the
   * query uses it. Never for machine queries — a paragraph with a straight quote or a "-5%" would
   * AND every word.
   */
  websearch?: boolean;
  /**
   * The query's vector, already computed (a second search for the same text), or null to search by
   * keywords without trying the key (it was refused earlier in the same scan). Undefined: embed it.
   */
  queryVector?: number[] | null;
}

export interface KbSearchReport {
  /** "hybrid": meaning + keywords; "keyword": no query vector (no key, or the key refused). */
  mode?: "hybrid" | "keyword";
  /** Why the key failed, status only (lib/ai/embeddings embedFailure): never the provider's text. */
  embedError?: string;
  /** The vector the search used (null: keywords only), for a second search of the same text. */
  queryVector?: number[] | null;
}

/** A URL discovered from a sitemap / GSC index / user input, before fetching. */
export interface DiscoveredUrl {
  url: string;
  lastmod: number | null;
}

export interface DiscoverOptions {
  max?: number;
  extraUrls?: string[];
  sitemaps?: string[];
  /** Skip robots/sitemap/GSC discovery — only use `sitemaps` + `extraUrls`. */
  sourcesOnly?: boolean;
}

/** Normalised result of fetching one page, from either the crawl service or plain fetch. */
export interface FetchedPage {
  ok: boolean;
  statusCode: number;
  finalUrl: string;
  title: string;
  markdown: string;
  etag: string | null;
  lastModified: string | null;
  contentHash: string;
  wordCount: number;
  noindex: boolean;
  /**
   * Who read it: "crawl4ai" when the crawler sidecar rendered it in its browser (main content
   * only, the page's scripts run), "direct" for a plain fetch here (or the sidecar's own plain
   * fallback), which sees only the HTML as served.
   */
  renderer: "crawl4ai" | "direct";
}

export interface KbSyncOptions extends DiscoverOptions {
  /** Re-fetch and re-embed even when hash/lastmod say nothing changed. */
  force?: boolean;
  /**
   * With an embeddings key, also embed the chunks indexed without one (keyword search only so far).
   * It spends the key, so only a sync the user asked for passes it (the Knowledge Base page and
   * AI chat's kb_sync both ask first) — never the scheduled refresh.
   */
  backfill?: boolean;
  /**
   * Never call the embeddings API, key or not: new and changed pages are kept for keyword search
   * and wait for the user's next asked sync (`backfill`) for their vectors. For unattended
   * refreshes (/api/cron), which have nobody to ask. Also implied inside withoutSpend (lib/ai/no-spend).
   */
  keywordOnly?: boolean;
}

export interface KbSyncProgress {
  phase: string;
  done: number;
  total: number;
}

export interface KbSyncResult {
  property: string;
  discovered: number;
  fetched: number;
  added: number;
  updated: number;
  skipped: number;
  removed: number;
  chunks: number;
  tookMs: number;
  /** Chunks given a vector this run (new pages and the backfill). */
  embedded?: number;
  /** Chunks this run kept without one: no key, or the key refused. */
  keywordOnly?: number;
  /** Chunks of the whole index still without a vector after the run. */
  unembedded?: number;
  /** "keyword" when the index can only be searched by keywords (no embeddings key, or it was refused). */
  search?: "hybrid" | "keyword";
  /** Why embedding failed, when the key was set but refused. */
  embedError?: string;
}

export interface KbSyncJob {
  id: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  property: string;
  startedAt: number;
  finishedAt?: number;
  result?: KbSyncResult;
  error?: string;
}
