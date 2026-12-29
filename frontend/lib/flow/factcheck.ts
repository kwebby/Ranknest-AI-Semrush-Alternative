/**
 * Fact-check a generated document against the live web.
 *
 * Two model passes: first pull out the checkable claims (statistics, dates, named
 * facts — never opinions or CTAs), then judge each one on its own against fresh search
 * results. Judging claims separately, three at a time, keeps each prompt short enough
 * that the evidence actually fits, and the verdict prompt is deliberately conservative:
 * anything short of clear evidence comes back "unverified" rather than "supported".
 *
 * With no model configured the report is empty rather than an error — the node simply
 * shows nothing to check.
 *
 * Server-only.
 */

import { activeConfig, complete } from "@/lib/ai/provider";
import { webSearch } from "@/lib/ai/web-search";
import type { FactClaim, FactReport, FactVerdict, ProgressFn } from "@/lib/flow/types";

const VERDICTS: FactVerdict[] = ["supported", "contradicted", "unverified"];

/** Tolerant JSON reader — models like to wrap their object in prose or a code fence. */
function parseJsonObject<T>(raw: string): T | null {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1)) as T;
      } catch {
        break;
      }
    }
  }
  return null;
}

interface ClaimsJson {
  claims?: unknown;
}

interface VerdictJson {
  verdict?: unknown;
  confidence?: unknown;
  evidence?: unknown;
  /** 1-based index into the evidence list the model cited. */
  sourceIndex?: unknown;
}

export async function runFactCheck(markdown: string, onProgress?: ProgressFn): Promise<FactReport> {
  if (!(await activeConfig())) return { claims: [], checked: 0 };

  onProgress?.("Extracting claims", 0, 3);
  const extracted =
    (await complete(
      [
        {
          role: "system",
          content:
            "You extract the specific, checkable factual claims from a piece of content — statistics, dates, named facts, definitive statements about the world. Ignore opinions, calls to action, instructions, and subjective marketing language. Output strictly valid JSON.",
        },
        {
          role: "user",
          content: `Return ONLY JSON { "claims": string[] } — up to 8 standalone factual claims (each a complete sentence) from:

${markdown.slice(0, 7000)}`,
        },
      ],
      { maxTokens: 900, temperature: 0.2 },
    )) ?? "";

  const raw = parseJsonObject<ClaimsJson>(extracted)?.claims;
  const claims = (Array.isArray(raw) ? raw.map((c) => String(c).trim()).filter(Boolean) : []).slice(0, 8);
  if (!claims.length) {
    onProgress?.("Complete", 3, 3);
    return { claims: [], checked: 0 };
  }

  onProgress?.("Searching the web", 1, 3);
  const results: FactClaim[] = new Array(claims.length);
  let next = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= claims.length) return;
      const claim = claims[index];

      // Free results only. The Flow page never tells the user a fact-check can spend DataForSEO
      // credits, so web search's paid Google fallback (when the free search finds fewer than two
      // results) is never made here — up to 8 claims would each have bought one without a word.
      // A thin search reads as "unverified", which is what it is.
      const search = await webSearch(claim, { num: 4, read: 1, confirmPaid: async () => false }).catch(() => null);
      const evidence = (search?.results ?? [])
        .map((r, i) => `[${i + 1}] ${r.title} — ${r.url}\n${r.snippet}${r.excerpt ? `\n${r.excerpt}` : ""}`)
        .join("\n\n")
        .slice(0, 3200);

      const judged =
        parseJsonObject<VerdictJson>(
          (await complete(
            [
              {
                role: "system",
                content:
                  "You fact-check ONE claim against web evidence. Verdict: 'supported' (evidence clearly backs it), 'contradicted' (evidence clearly refutes it), or 'unverified' (evidence is insufficient or absent). Be conservative. Output strictly valid JSON.",
              },
              {
                role: "user",
                content: `CLAIM: ${claim}

WEB EVIDENCE:
${evidence || "(no results)"}

Return ONLY JSON { "verdict": "supported|contradicted|unverified", "confidence": number 0-1, "evidence": string (one sentence why), "sourceIndex": number (the [n] that best supports the verdict, or null) }`,
              },
            ],
            { maxTokens: 400, temperature: 0.1 },
          )) ?? "",
        ) ?? {};

      const verdict = VERDICTS.includes(String(judged.verdict) as FactVerdict)
        ? (judged.verdict as FactVerdict)
        : "unverified";
      const sourceIndex = typeof judged.sourceIndex === "number" ? judged.sourceIndex - 1 : -1;

      results[index] = {
        claim,
        verdict,
        confidence: Math.max(0, Math.min(1, Number(judged.confidence) || 0)),
        evidence: String(judged.evidence ?? ""),
        source: (search?.results ?? [])[sourceIndex]?.url,
      };
      done++;
      onProgress?.(`Checking claims ${done}/${claims.length}`, 2, 3);
    }
  };

  await Promise.all(Array.from({ length: Math.min(3, claims.length) }, worker));
  onProgress?.("Complete", 3, 3);
  return { claims: results.filter(Boolean), checked: claims.length };
}
