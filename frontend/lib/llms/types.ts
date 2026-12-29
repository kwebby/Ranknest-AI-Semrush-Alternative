/**
 * Types for the llms.txt generator — the /llms screen, its API routes and the
 * background job store all speak these shapes.
 *
 * Pure types: safe to import from client components.
 */

/** Where the URL list comes from. "crawl" needs no Google connection at all. */
export type LlmsSource = "sitemap" | "gsc" | "crawl";

/** What one fetched page yielded. `status` is 0 when the fetch itself failed. */
export interface PageMeta {
  url: string;
  status: number;
  title: string;
  description: string;
  excerpt: string;
  wordCount: number;
}

/** Same as PageMeta but still carrying the outbound links the crawler follows. */
export interface CrawledPage extends PageMeta {
  links: string[];
}

export interface LlmsPage {
  url: string;
  title: string;
  description: string;
  /** Section heading this page will be listed under ("Docs", "Pricing", …). */
  section: string;
  /** User can untick pages before export; everything starts included. */
  include: boolean;
  /** Belongs under llms.txt's "## Optional" section (legal, blog archives, tags). */
  optional: boolean;
  excerpt: string;
  wordCount: number;
}

export interface LlmsDoc {
  domain: string;
  source: LlmsSource;
  generatedAt: string;
  /** URLs discovered before the maxPages cap — fetched is how many we actually read. */
  totalUrls: number;
  fetched: number;
  aiEnhanced: boolean;
  siteName: string;
  /** The blockquote line right under the H1. */
  summary: string;
  /** Optional extra orienting paragraph; "" when there's nothing worth adding. */
  intro: string;
  /** Non-optional sections, in llms.txt display order. */
  sectionOrder: string[];
  pages: LlmsPage[];
}

export interface LlmsJobInput {
  source: LlmsSource;
  domain: string;
  siteUrl?: string | null;
  /** Whose Brand Voice the AI summary is written with (./site llmsBrandSite). null: none. */
  brandSite?: string | null;
  sitemapUrl?: string;
  maxPages: number;
  useAi: boolean;
  /** Optional per-run model for the AI summary; falls back to the Settings default. */
  aiProvider?: "openrouter" | "openai" | "chatgpt" | "claude";
  aiModel?: string;
  /**
   * The user chose this site themselves (the llms.txt page, or AI chat's own property), so when
   * it runs on their own machine or network that one host is read anyway (lib/llms/crawl).
   * Absent, only public addresses are fetched.
   */
  trustTarget?: boolean;
}

export type LlmsJobStatus = "running" | "done" | "error";

export interface LlmsJob {
  id: string;
  status: LlmsJobStatus;
  /** Human-readable step, streamed to the progress bar. */
  phase: string;
  done: number;
  total: number;
  error?: string;
  result?: LlmsDoc;
  /** History id of the persisted doc, once saved. */
  savedId?: string;
  finishedAt?: number;
}

/** Progress callback shared by the crawl/fetch strategies. */
export type LlmsProgress = (phase: string, done: number, total: number) => void;
