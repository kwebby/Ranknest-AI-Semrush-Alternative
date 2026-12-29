/**
 * Google AI Mode as AI Responses' fifth answer: the reader's AiModeAnswer (lib/serp/aimode) in the
 * AiAnswer shape the other four use, so the page's card, the collective analysis, the History bundle
 * and AI chat's ai_responses (named / cited) all read it the same way. Its cited sources become the
 * card's sources; ads inside the answer travel separately and are never counted as sources.
 *
 * Client-safe (types and one pure function), so the page and the tests can use it too.
 */

import type { AiAnswer } from "./ai-responses";
import { AI_MODE_MODEL } from "./ai-responses";
import type { AiModeAnswer, AiModeDevice } from "@/lib/serp/aimode-types";
import { renumberCitations } from "@/lib/serp/aimode-view";

export interface AiModeWhere {
  location: string;
  /** The code AI Mode was asked in (after checkAiModeLanguage's mapping). */
  language: string;
  device: AiModeDevice;
}

/** "United States · en · desktop" */
export const aiModeMarket = (w: AiModeWhere): string => `${w.location} · ${w.language} · ${w.device}`;

/**
 * The answer as AI Responses shows it. Each paragraph's citations carry the source list's numbers, so
 * "[3]" in the text is the third source on the card. An empty AI Mode answer has no text: callers
 * treat it as "no answer" (the page's error line, chat's "it returned no text").
 */
export function aiModeToAnswer(answer: AiModeAnswer, cost: number | null, where: AiModeWhere): AiAnswer {
  const textParts = answer.parts.filter((p) => p.kind === "text" || p.kind === "table");
  // The per-paragraph Markdown renumbered (the answer's own Markdown numbers citations per paragraph).
  const text = textParts.length
    ? answer.parts
        .map((p) => {
          if (p.kind === "text") return [p.title ? `### ${p.title}` : "", renumberCitations(p.markdown || p.text, p.references)].filter(Boolean).join("\n\n");
          // Built from the cells: the element's own Markdown carries citation links inside header cells
          // (and can lose its line breaks).
          if (p.kind === "table") return p.header.length ? [p.header, p.header.map(() => "---"), ...p.rows].map((r) => `| ${r.map((c) => c.replace(/\|/g, "/")).join(" | ")} |`).join("\n") : p.markdown;
          if (p.kind === "code") return p.code ? `\`\`\`${p.language}\n${p.code}\n\`\`\`` : "";
          if (p.kind === "expanded") return [p.title ? `### ${p.title}` : "", ...p.components.map((c) => renumberCitations(c.markdown || c.text, c.references))].filter(Boolean).join("\n\n");
          return "";
        })
        .filter(Boolean)
        .join("\n\n")
    : answer.markdown;
  const ads = answer.parts.flatMap((p) => (p.kind === "ads" ? p.ads : [])).map((a) => ({ title: a.title, url: a.url, domain: a.domain, websiteName: a.websiteName }));
  return {
    provider: "ai_mode",
    model: AI_MODE_MODEL,
    answer: answer.empty ? "" : text.trim(),
    reasoning: null,
    sources: answer.references.map((r) => ({ title: r.title || r.source || r.domain, url: r.url })),
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    // It is Google Search: always grounded on the web.
    webSearch: true,
    cost,
    datetime: answer.datetime || null,
    fanOut: [],
    ...(answer.checkUrl ? { checkUrl: answer.checkUrl } : {}),
    ...(answer.followUps.length ? { followUps: answer.followUps.map((f) => f.query) } : {}),
    ...(ads.length ? { ads } : {}),
    market: aiModeMarket(where),
  };
}
