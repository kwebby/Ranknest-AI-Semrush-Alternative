/**
 * Optional AI polish for a generated llms.txt: rewrite the blockquote summary and add a
 * short orienting intro from the page list.
 *
 * Strictly best-effort — the caller keeps the deterministic summary from lib/llms/build
 * whenever this returns null (no provider configured, bad JSON, request failed). That's
 * why every failure path returns null instead of throwing.
 *
 * Server-only.
 */

import { activeConfig, complete, configFor, type AiProvider } from "@/lib/ai/provider";
import { withBrandPrompt } from "@/lib/brand/prompt";
import type { LlmsDoc } from "./types";

/** Enough pages for the model to understand the site without blowing the context. */
const MAX_PAGES_IN_PROMPT = 28;

const SYSTEM_PROMPT =
  "You write concise, factual llms.txt metadata. No marketing fluff, no headings, plain sentences. Output strictly valid JSON.";

/**
 * Pull the first balanced JSON object out of a model reply — models wrap JSON in fences
 * or prose often enough that a plain JSON.parse fails. String-aware brace counting so
 * braces inside quoted values don't end the object early.
 */
function extractJsonObject(text: string): Record<string, unknown> | null {
  let body = text.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();

  const start = body.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(body.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

export interface LlmsAiSummary {
  summary: string;
  intro: string;
  /** "provider:model" — recorded so the UI can show what wrote the copy. */
  model: string;
}

export async function enhanceLlmsDoc(
  doc: LlmsDoc,
  /** Run on a specific model instead of the Settings default. */
  override?: { provider: AiProvider; model: string } | null,
  /** The exact property whose Brand Voice goes to the model. Without one, no brand does. */
  brandSite: string | null = null,
): Promise<LlmsAiSummary | null> {
  const cfg = override
    ? ((await configFor(override.provider, override.model)) ?? (await activeConfig()))
    : await activeConfig();
  if (!cfg) return null;

  const pageList = doc.pages
    .slice(0, MAX_PAGES_IN_PROMPT)
    .map((p) => `- [${p.section}] ${p.title}${p.description ? ` — ${p.description}` : ""}`)
    .join("\n");

  const system = await withBrandPrompt(SYSTEM_PROMPT, brandSite);
  const user = `Site: ${doc.siteName} (${doc.domain})
Key pages:
${pageList}

Return ONLY JSON: { "summary": string (1-2 plain sentences for the llms.txt blockquote — what this site/product is and does, the context an LLM needs), "intro": string (0-2 sentences of extra orienting context with NO markdown headings; "" if nothing essential to add) }`;

  try {
    const reply = await complete(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { maxTokens: 1200, temperature: 0.4, override: { provider: cfg.provider, model: cfg.model } },
    );
    const parsed = reply ? extractJsonObject(reply) : null;
    if (!parsed) return null;

    return {
      summary: String(parsed.summary ?? "").trim(),
      intro: String(parsed.intro ?? "").trim(),
      model: `${cfg.provider}:${cfg.model}`,
    };
  } catch {
    return null;
  }
}
