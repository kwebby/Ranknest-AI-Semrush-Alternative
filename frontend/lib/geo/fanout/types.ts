/**
 * Query Fan-Out (GEO → Query Fan-Out): the shared contract between the Queries/Opportunities pages
 * (F1) and the Grounding page (F2). Keep this file to types only: both sides import it.
 *
 * "Fan-out" = the sub-queries an AI search engine runs to write one answer. ChatGPT, Gemini and Claude
 * give the real ones (DataForSEO); Perplexity may give none (real Sonar, 2026-10-30: null); Google AI Mode
 * does not expose them to anyone, so the Google list is PREDICTED by the user's own AI model and always
 * labelled so (`predicted: true`).
 */

export type FanoutEngine = "chatgpt" | "gemini" | "claude" | "perplexity" | "google_predicted";

export interface FanoutCitation {
  url: string;
  domain: string;
  title: string | null;
  start: number | null;
  end: number | null;
}

export interface FanoutAnswer {
  id: string;
  scope: string;
  keyword: string;
  engine: FanoutEngine;
  model: string | null;
  text: string; // clipped (≤ 8,000 chars); "" for google_predicted
  fanOut: string[];
  citations: FanoutCitation[]; // start/end index into text when the API gave them
  pool: { url: string; domain: string }[]; // retrieved (ChatGPT scraper search_results); [] = unknown
  brand: { cited: boolean; mentioned: boolean; position: number | null };
  predicted: boolean;
  cost: number;
  createdAt: string;
  /** The lookup this answer belongs to (one request, several engines). Absent on older answers. */
  runId?: string;
  /** The market it was asked in. Absent on older answers. */
  market?: { locationName: string; languageCode: string } | null;
}
// F1 exports from lib/geo/fanout/store.ts: listFanoutAnswers(scope: string, keyword?: string): Promise<FanoutAnswer[]>
