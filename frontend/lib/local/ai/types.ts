/**
 * Local AI visibility: which AI engines are asked, what one asking saves, and the page's vocabulary.
 * Client-safe.
 *
 * A check asks every prompt on every chosen engine. Each answer is saved as text, its cited sources,
 * and the businesses it lists in order when the engine gives such a list (ChatGPT's local business
 * cards). Who is named, and where, is worked out when the page reads the run (./analyse), against
 * the places this business's scans know, so a later scan improves the matching of earlier answers.
 */

export type AiEngine = "chatgpt" | "gemini" | "ai_mode" | "perplexity" | "claude";

/** Display order. The first three are on by default. */
export const AI_ENGINES: readonly AiEngine[] = ["chatgpt", "gemini", "ai_mode", "perplexity", "claude"];
export const DEFAULT_ENGINES: readonly AiEngine[] = ["chatgpt", "gemini", "ai_mode"];
/** Asked through LLM Responses, one Live answer each, billed at the model's own price (an estimate). */
export const ANSWER_ENGINES: readonly AiEngine[] = ["perplexity", "claude"];

export const ENGINE_LABEL: Record<AiEngine, string> = {
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  ai_mode: "Google AI Mode",
  perplexity: "Perplexity",
  claude: "Claude",
};

/** The brand chip each engine shows (lib/brand-icons.ts). */
export const ENGINE_ICON: Record<AiEngine, string> = { chatgpt: "chatgpt", gemini: "gemini", ai_mode: "googleai", perplexity: "perplexity", claude: "claude" };

export const isEngine = (v: unknown): v is AiEngine => typeof v === "string" && (AI_ENGINES as readonly string[]).includes(v);

/** Standard: queued (≤ 45 min, cheapest), task ids saved as soon as they're posted. Live: answers in seconds, 3× the price. */
export type AiMode = "standard" | "live";

export const MAX_PROMPTS = 20;
export const PROMPT_MAX_CHARS = 300;

/** A business an answer lists as a card (ChatGPT's local businesses), in the answer's order. */
export interface ListedBusiness {
  name: string;
  domain: string | null;
}

/** One answer, as saved. Every string in it is the AI's: shown as text only. */
export interface AiAnswer {
  /** Did the engine answer at all. */
  answered: boolean;
  /** The answer's words: Markdown with link targets, images and citation marks removed (≤ 8,000 characters). */
  text: string;
  /** Cited pages, in the answer's order, one per URL. */
  sources: { domain: string; url: string }[];
  /** Businesses the engine listed as cards, in order (ChatGPT). */
  listed: ListedBusiness[];
  /** Names the engine marked as brands or places (ChatGPT's brand entities). */
  entities: string[];
  /** The model that answered, when the engine says. */
  model?: string;
}

/**
 * One prompt on one engine.
 *   posting      being sent to the queue (its tag finds it again if the answer to the POST is lost)
 *   posted       in DataForSEO's queue; `taskId` collects it for free
 *   asking       a Live call in flight
 *   done         `answer` is saved
 *   failed       DataForSEO refused it or answered with an error (`error`)
 *   interrupted  a Live call the app stopped during: it may have been charged
 *   lost         posted, but never came back
 */
export type AiTaskStatus = "posting" | "posted" | "asking" | "done" | "failed" | "interrupted" | "lost";

export interface AiTask {
  /** `${prompt index}:${engine}` */
  key: string;
  prompt: number;
  engine: AiEngine;
  status: AiTaskStatus;
  /** Sent to DataForSEO and echoed back: `la:<a fresh id for the run>:<key>`. */
  tag: string;
  taskId?: string;
  postedAt?: string;
  /** USD DataForSEO reported for this task. */
  cost: number;
  error?: string;
  answer?: AiAnswer;
}

export interface AiRunData {
  prompts: string[];
  engines: AiEngine[];
  mode: AiMode;
  /** Where the engines were asked from: the country for the scrapers, the business's point for AI Mode, its town for LLM Responses. */
  where: { country: string; countryCode: string | null; coordinate: string | null; city: string | null; language: string };
  /** The model asked on Perplexity and Claude. */
  models: Partial<Record<AiEngine, string>>;
  tasks: AiTask[];
}

export const taskKey = (prompt: number, engine: AiEngine): string => `${prompt}:${engine}`;
export const tagOf = (nonce: string, key: string): string => `la:${nonce}:${key}`;

/** Still waiting for an answer: the run isn't finished while any task is. */
export const isOpen = (t: Pick<AiTask, "status">): boolean => t.status === "posting" || t.status === "posted" || t.status === "asking";
