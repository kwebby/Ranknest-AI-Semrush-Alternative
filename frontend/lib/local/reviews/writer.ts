/**
 * Drafting a reply with the user's own AI (Settings → AI), in the business's Brand Voice when it has one, with a
 * few short facts from its own website when the review asks about them (lib/local/kb). One request, no tools.
 * Server-only.
 *
 * Like the app's other AI writing (the Flow editor, X Master), nothing is priced in advance: the app has no price
 * list for text models. The page says which model writes and how it's billed, from settings alone.
 */

import { activeConfig, complete, type AiProvider } from "@/lib/ai/provider";
import { brandPromptBlock } from "@/lib/brand/prompt";
import { replyFacts, type SiteFact } from "../kb";
import type { LocalBusiness } from "../types";
import { replyMessages, tidyReply } from "./reply";
import type { ReplyWriter, Review } from "./types";

const NAME: Record<AiProvider, string> = { openai: "OpenAI", openrouter: "OpenRouter", chatgpt: "ChatGPT", claude: "Claude" };

/** Which model writes drafts and how it's billed, or null when no AI is set up. Reads settings only. */
export async function writerInfo(): Promise<ReplyWriter | null> {
  const cfg = await activeConfig().catch(() => null);
  if (!cfg) return null;
  const who = NAME[cfg.provider] ?? cfg.provider;
  return {
    model: cfg.model,
    line:
      cfg.kind === "plan"
        ? `Written by ${cfg.model} on your ${who} plan: nothing extra is billed, and it counts toward the plan's limits.`
        : `Written by ${cfg.model}: one short request on your ${who} key, billed at that model's rate.`,
  };
}

export class NoAiError extends Error {
  constructor() {
    super("No AI provider configured. Add an OpenAI or OpenRouter key in Settings.");
    this.name = "NoAiError";
  }
}

/**
 * Drafts the owner's reply to one review. Throws NoAiError with no AI set up, and a plan's own error as it is.
 * `facts`: what the reply was given from the business's own website (lib/local/kb replyFacts: free, its
 * Knowledge Base), with each fact's page, so a page can say where they came from.
 */
export async function writeReply(business: LocalBusiness, review: Review, signal?: AbortSignal): Promise<{ text: string; model: string; facts: SiteFact[] }> {
  const cfg = await activeConfig().catch(() => null);
  const brand = await brandPromptBlock(business.property).catch(() => "");
  const facts = await replyFacts(business, review).catch(() => [] as SiteFact[]);
  const messages = replyMessages(review, { name: business.name, category: business.category, city: business.city }, brand, facts);
  const raw = await complete(messages, { maxTokens: 400, temperature: 0.6, signal });
  if (raw === null) throw new NoAiError();
  const text = tidyReply(raw);
  if (!text) throw new Error("The AI gave an empty reply. Try again.");
  return { text, model: cfg?.model ?? "", facts };
}
