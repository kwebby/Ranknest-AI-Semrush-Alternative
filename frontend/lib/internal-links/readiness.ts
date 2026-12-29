/**
 * Can the AI auto-linker run for a property right now, and on what? Free to ask — no model call and
 * no embeddings call — so the Internal Links page can say what is missing BEFORE it asks the user
 * to spend, and name the AI it will spend on in that ask.
 *
 * Shared by GET /api/internal-links/autolink and POST /api/internal-links/inlinks. Server-only.
 */

import { activeConfig, isReasoningModel } from "@/lib/ai/provider";
import { embeddingsConfigured } from "@/lib/ai/embeddings";
import { getKbStats } from "@/lib/kb/store";
import { siteToChange, type SiteRefusal } from "@/lib/gsc/requestSite";
import type { AutolinkReason } from "./autolink";

const SOURCE_NAME: Record<string, string> = { openrouter: "OpenRouter", openai: "OpenAI", chatgpt: "ChatGPT plan", claude: "Claude plan" };

export interface AutolinkReadiness {
  /** The property the KB is searched under: the request's, when the account has it, and never another. */
  property: string | null;
  ready: boolean;
  /** Why not, when not ready (the first thing to fix). */
  reason?: AutolinkReason;
  /** More about `reason`, when the property was refused. */
  detail?: string;
  kbPages: number;
  /**
   * How the knowledge base is searched: "keyword" without an embeddings key (an info line on the
   * page, not a blocker — the model still judges every candidate, which is what makes keyword
   * candidates good enough), "hybrid" with one.
   */
  search: "hybrid" | "keyword";
  /** The AI the run spends on, as the user knows it: "OpenAI · gpt-4o-mini", "Claude plan". */
  ai: { ready: boolean; label: string; reasoning: boolean };
}

/** "OpenAI · gpt-4o-mini", "ChatGPT plan", "Claude plan · sonnet". */
export function aiLabel(cfg: { provider: string; model: string } | null): string {
  if (!cfg) return "";
  const source = SOURCE_NAME[cfg.provider] ?? cfg.provider;
  return cfg.model && cfg.model !== "default" ? `${source} · ${cfg.model}` : source;
}

/**
 * A refused property as the reasons these tools' pages already explain. "kb_error" says the search
 * couldn't be done, that nothing was spent and to try again. "no_property" says to pick one.
 */
export function autolinkRefusal(refusal: SiteRefusal): { reason: AutolinkReason; detail?: string } {
  if (refusal.error === "sites_unavailable") return { reason: "kb_error", detail: "RanknestAI couldn't check which sites your Google account has" };
  return refusal.error === "unknown_property" ? { reason: "no_property", detail: "This Google account doesn't have that site." } : { reason: "no_property" };
}

export async function autolinkReadiness(requested: string | null | undefined): Promise<AutolinkReadiness> {
  // A run spends (the model, and the embeddings key), so the property has to be named.
  const site = await siteToChange(requested);
  const property = site.property ?? null;
  const [cfg, embeddings, stats] = await Promise.all([
    activeConfig().catch(() => null),
    embeddingsConfigured().catch(() => false),
    property ? getKbStats(property) : Promise.resolve({ pages: 0 }),
  ]);
  const ai = { ready: !!cfg, label: aiLabel(cfg), reasoning: !!cfg && isReasoningModel(cfg.model) };
  // In the order the user has to fix them: a site, its knowledge base, an AI. No embeddings key
  // is not on the list: the knowledge base is then searched by keywords alone.
  const refused = site.refusal && autolinkRefusal(site.refusal);
  const reason: AutolinkReason | undefined = refused ? refused.reason : !stats.pages ? "no_kb_pages" : !cfg ? "no_ai" : undefined;
  return { property, ready: !reason, ...(reason ? { reason } : {}), ...(refused?.detail ? { detail: refused.detail } : {}), kbPages: stats.pages, search: embeddings ? "hybrid" : "keyword", ai };
}

/**
 * A failed model call in plain words. A plan's own error already speaks to the user; a key's
 * "chat 429: {...}" does not, and its body may echo request details, so only the status is kept.
 */
export function aiFailureMessage(err: unknown): string {
  const e = err as { name?: string; message?: string } | null;
  if (e?.name === "PlanError" && e.message) return e.message.slice(0, 240);
  if (e?.name === "AbortError" || e?.name === "TimeoutError") return "it took too long to answer";
  const status = Number(/^chat (\d{3})\b/.exec(String(e?.message ?? ""))?.[1]);
  if (status === 401 || status === 403) return `the AI provider refused the key (${status}) — check it in Settings → API keys & models`;
  if (status === 402 || status === 429) return `the AI provider is out of credits or rate-limited (${status})`;
  if (status >= 500) return `the AI provider is having trouble (${status})`;
  if (status) return `the AI provider answered ${status}`;
  return "it could not be reached";
}
