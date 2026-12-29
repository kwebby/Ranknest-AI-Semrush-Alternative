/**
 * What X Master's writing costs, for the question asked before it's paid for (lib/x/paid, `price`).
 *
 * The app has no price list for text models: the user's own key is billed at that provider's rate for
 * that model. So this says what's known for certain: which model and key, and the most one run can use,
 * or that a plan bills nothing extra. Finding out spends nothing: it only reads settings.
 *
 * Server-only.
 */

import { embeddingSource } from "@/lib/ai/embeddings";
import { aiCapabilities, aiConfigured, type AiProvider } from "@/lib/ai/provider";
import { envValue } from "@/lib/env-file";
import { postsUsd, roundUsd, searchUsd, upToUsd, xData, type XReading } from "@/lib/x/data-provider";
import { liveTrackers, POSTS_PER_TRACKER } from "@/lib/x/ideas";
import { knownUser } from "@/lib/x/people";
import type { XTracker } from "@/lib/x/types";

const NAME: Record<AiProvider, string> = { openai: "OpenAI", openrouter: "OpenRouter", chatgpt: "ChatGPT", claude: "Claude" };

/** The AI's part: one request, with the most it can use. */
async function completion(override: { provider: AiProvider; model: string } | null | undefined): Promise<string> {
  const provider = override?.provider ?? (await aiCapabilities()).provider;
  if (provider === "chatgpt" || provider === "claude") {
    return `It runs on your ${NAME[provider]} plan, so nothing extra is billed. It counts toward your plan's limits.`;
  }
  const model = override?.model || (await envValue("AI_MODEL")) || "your model";
  return `One request to ${model} on your ${NAME[provider]} key, using up to about 4,000 tokens in and 2,400 out. ${NAME[provider]} bills it at that model's rate.`;
}

/** Searching the brain first: each search is one small embeddings request. */
async function searches(n: number): Promise<string> {
  const key = n ? await embeddingSource().catch(() => null) : null;
  return key ? ` Before that, ${n === 1 ? "one search of your brain, a small embeddings request" : `${n} searches of your brain, each a small embeddings request`} on your ${key} key.` : "";
}

/**
 * Nothing to ask about yet, because no key and model are set up to write with. (A plan that's signed out
 * says so itself when it's asked.) Checking spends nothing.
 */
export async function noAiYet(override: { provider: AiProvider; model: string } | null | undefined): Promise<boolean> {
  if (override) return false;
  const { provider } = await aiCapabilities();
  return provider !== "chatgpt" && provider !== "claude" && !(await aiConfigured());
}

/** Writing a post, thread or video script (POST /api/x/compose). */
export async function writingPrice(o: { source: string; model?: { provider: AiProvider; model: string } | null }): Promise<string> {
  // The voice search always runs, and "from your index" also searches for what to write about.
  return `${await completion(o.model)}${await searches(o.source === "brain" ? 2 : 1)}`;
}

/** The most that reading these trackers for ideas can cost. */
export async function trackersUsd(x: XReading, trackers: Pick<XTracker, "kind" | "target">[]): Promise<number> {
  let usd = 0;
  for (const t of trackers) usd += t.kind === "topic" ? searchUsd(x, POSTS_PER_TRACKER) : postsUsd(x, POSTS_PER_TRACKER, !!(await knownUser(t.target)));
  return roundUsd(usd);
}

/** Writing ideas (POST /api/x/ideas/generate). Live posts are read from the enabled trackers first. */
export async function ideasPrice(property: string, o: { liveTrackers: boolean; model?: { provider: AiProvider; model: string } | null }): Promise<string> {
  const x = o.liveTrackers ? await xData() : null;
  const trackers = x ? await liveTrackers(property) : [];
  const reads = x && trackers.length ? ` First it reads ${trackers.length === 1 ? "1 tracker" : `${trackers.length} trackers`} through ${x.label}, ${POSTS_PER_TRACKER} posts${trackers.length === 1 ? "" : " each"}, for ${upToUsd(await trackersUsd(x, trackers))}${trackers.length === 1 ? "" : " in all"}.` : "";
  return `${await completion(o.model)}${reads}${await searches(1)}`;
}
