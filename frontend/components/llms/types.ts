/**
 * Shapes the llms.txt generator works with — shared by the builder, the editor
 * and the polling hook.
 */

export type LlmsSource = "crawl" | "sitemap" | "gsc";

/** One crawled/fetched page as the generator API returns it. */
export interface PageMeta {
  url: string;
  status: number;
  title: string;
  description: string;
  excerpt: string;
  wordCount: number;
}

export interface LlmsPage {
  url: string;
  title: string;
  description: string;
  section: string;
  include: boolean;
  /** Renders under "## Optional" instead of its own section. */
  optional: boolean;
  excerpt: string;
  wordCount: number;
}

export interface LlmsResult {
  domain: string;
  source: LlmsSource;
  generatedAt: string;
  totalUrls: number;
  fetched: number;
  aiEnhanced: boolean;
  siteName: string;
  summary: string;
  intro: string;
  sectionOrder: string[];
  pages: LlmsPage[];
}

export interface LlmsProgress {
  phase: string;
  done: number;
  total: number;
}

export interface LlmsRequest {
  source: LlmsSource;
  domain: string;
  siteUrl: string | null;
  sitemapUrl?: string;
  maxPages: number;
  useAi: boolean;
  /** Per-run AI model for the summary; omitted means "use the Settings default". A plan is
   *  "chatgpt" | "claude" ("Use my ChatGPT plan" / "Use my Claude plan"), with the plan's model id. */
  aiProvider?: "openrouter" | "openai" | "chatgpt" | "claude";
  aiModel?: string;
}
