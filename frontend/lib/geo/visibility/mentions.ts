/**
 * Mentions found by the user's own keyword checks (aivis_mentions, ./findings) next to the AI
 * mentions database's prompts (the Mentions tab's paid report and "Get every mention"): the shared
 * vocabulary. Client-safe. The merge, the counts and the paging run in SQL on the server (./findings
 * mentionsTable), so the Overview, the Mentions banner and its table header always show the same numbers.
 *
 * Rows match by folded question + platform family: the database reports "Google AI" (AI Overviews)
 * and "ChatGPT"; a keyword check reports AI Mode, AI Overviews, ChatGPT, Gemini, Claude, Perplexity —
 * AI Mode and AI Overviews are both Google's, so they meet the database's "Google AI" row.
 */

import type { AiVisPrompt } from "@/lib/geo/types";
import type { MentionOrigin } from "@/lib/geo/mentions/types";
import { keywordKey } from "./keywords";
import type { VisPlatform } from "./types";

/** One keyword × platform where a check's answer cited or named the target. */
export interface CheckMention {
  key: string;
  keyword: string;
  platform: VisPlatform;
  cited: boolean;
  named: boolean;
  position: number | null;
  url: string | null;
  /** A short excerpt of the answer (≤ 240 chars): text from the AI, shown as text only. */
  excerpt: string;
  firstFound: string;
  lastSeen: string;
  /** A later check of the same keyword and platform did not find the target again. */
  goneAt: string | null;
}

export type MentionFamily = "google" | "chatgpt" | "gemini" | "claude" | "perplexity" | "other";

export const FAMILY_LABEL: Record<MentionFamily, string> = {
  google: "Google AI",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  claude: "Claude",
  perplexity: "Perplexity",
  other: "AI",
};

export function familyOfPlatform(p: VisPlatform): MentionFamily {
  return p === "ai_mode" || p === "ai_overview" ? "google" : p;
}

/** The database's platform label ("Google AI", "ChatGPT", or DataForSEO's raw key) as a family. */
export function familyOfLabel(label: string): MentionFamily {
  const l = String(label ?? "").toLowerCase();
  if (l.includes("chat") || l.includes("gpt")) return "chatgpt";
  if (l.includes("google") || l.includes("overview") || l.includes("ai_mode") || l.includes("ai mode")) return "google";
  if (l.includes("gemini")) return "gemini";
  if (l.includes("claude")) return "claude";
  if (l.includes("perplexity")) return "perplexity";
  return "other";
}

export const mentionKey = (question: string, family: MentionFamily): string => `${keywordKey(question)}|${family}`;

/** A row of the Mentions tab's "Prompts mentioning {brand}" table: the database's prompt, a check's mention, or both. */
export interface MergedPrompt extends AiVisPrompt {
  /** Where the row comes from: "check" = found by your own checks and searches, "database" = the AI mentions database. */
  found: "check" | "database" | "both";
  /** Found by a check, and the database (a real, saved report) did not have it. */
  isNew: boolean;
  /** Named in the answer (not necessarily linked), by a check. */
  named: boolean;
  /** The checked platforms behind the row (AI Mode and AI Overviews can both feed one "Google AI" row). */
  checkPlatforms: VisPlatform[];
  excerpt: string;
  firstFound: string | null;
  lastSeen: string | null;
  /** Every check behind the row stopped finding the target since. */
  gone: boolean;
  /** Folded question and platform family: what the row detail asks for. */
  fkey?: string;
  fam?: string;
  /** "Get every mention" stored its answer, sources and the rest: the row has a detail to open. */
  hasDetail?: boolean;
  /** Everywhere it was seen, for the Source column (lib/geo/mentions/types ORIGIN_LABEL). */
  origins?: MentionOrigin[];
}
