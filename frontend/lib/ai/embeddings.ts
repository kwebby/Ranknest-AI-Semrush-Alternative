/**
 * Text embeddings for the chat memory and the knowledge base.
 *
 * Independent of the chat provider: we prefer OpenAI's key when present (its embedding
 * endpoint is the one the model names refer to) and only fall back to OpenRouter, so a
 * user on an OpenRouter chat model still gets embeddings if they added an OpenAI key.
 *
 * The vector column dimension is fixed at EMBEDDING_DIM — changing the model to one
 * with a different width requires a schema migration, not just an env change.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { spendHeld } from "./no-spend";

export const EMBEDDING_DIM = 1536;

interface EmbeddingConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

async function embeddingConfig(): Promise<EmbeddingConfig | null> {
  const model = (await envValue("EMBEDDING_MODEL")) || "text-embedding-3-small";

  const openaiKey = await envValue("OPENAI_API_KEY");
  if (openaiKey) return { baseUrl: "https://api.openai.com/v1", apiKey: openaiKey, model };

  const openrouterKey = await envValue("OPENROUTER_API_KEY");
  if (openrouterKey) {
    return { baseUrl: "https://openrouter.ai/api/v1", apiKey: openrouterKey, model };
  }
  return null;
}

/** Whether memory/KB features can work at all (Settings surfaces this to the user). */
export async function embeddingsConfigured(): Promise<boolean> {
  return (await embeddingConfig()) !== null;
}

/** Which key embeddings spend, as the user knows it — for "uses your OpenAI key" asks. Null: none. */
export async function embeddingSource(): Promise<"OpenAI" | "OpenRouter" | null> {
  const cfg = await embeddingConfig();
  return !cfg ? null : cfg.baseUrl.includes("openrouter") ? "OpenRouter" : "OpenAI";
}

/**
 * Embed a batch. Returns null (not an empty array) when no key is configured, so
 * callers can tell "not available" apart from "nothing to embed". Also null inside
 * withoutSpend (lib/ai/no-spend): unattended work never spends the key, and every
 * caller already treats null as "keep it for keyword search".
 *
 * `xPosts`: they're posts from X, which X doesn't allow to be used for training. OpenRouter then only
 * uses services that neither keep nor train on them.
 */
export async function embedMany(texts: string[], { xPosts = false }: { xPosts?: boolean } = {}): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  if (spendHeld()) return null;
  const cfg = await embeddingConfig();
  if (!cfg) return null;

  const res = await fetch(`${cfg.baseUrl}/embeddings`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: cfg.model, input: texts, ...(xPosts && cfg.baseUrl.includes("openrouter") ? { provider: { data_collection: "deny" } } : {}) }),
  });
  if (!res.ok) {
    throw new Error(`embeddings ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }

  const json = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
  // The API may return items out of order; realign so results match `texts` positionally.
  return (json.data ?? []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

export async function embed(text: string): Promise<number[] | null> {
  const vectors = await embedMany([text]);
  return vectors ? (vectors[0] ?? null) : null;
}

/**
 * A refused or failed embeddings call in words safe to show the user or hand a model: the HTTP
 * status at most, never the provider's own text — it can echo part of the key ("Incorrect API key
 * provided: sk-abcde****xyz1"), which no masking pattern reliably catches.
 */
export function embedFailure(err: unknown): string {
  const code = /embeddings (\d{3})/.exec(String((err as Error)?.message ?? err))?.[1];
  if (!code) return "the embeddings request failed";
  const why = code === "401" || code === "403" ? " (the key was refused)" : code === "402" || code === "429" ? " (out of credits or rate-limited)" : "";
  return `the embeddings API answered HTTP ${code}${why}`;
}

/**
 * Vectors for texts about to be stored, or null to store them for keyword search only: no key (a
 * ChatGPT or Claude plan), the key refused (`error` says why), an incomplete answer, or unattended
 * work. Never throws, because the text is stored either way — the user's next asked sync or
 * backfill gives it vectors. For indexers that used to drop the text without a key.
 */
export async function embedForIndex(texts: string[], opts: { xPosts?: boolean } = {}): Promise<{ vectors: number[][] | null; error?: string }> {
  try {
    const vectors = await embedMany(texts, opts);
    return { vectors: vectors && vectors.length === texts.length && vectors.every((v) => v?.length) ? vectors : null };
  } catch (err) {
    return { vectors: null, error: embedFailure(err) };
  }
}

/** pgvector literal — passed as a bound parameter and cast with `$n::vector` in SQL. */
export function toVector(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
