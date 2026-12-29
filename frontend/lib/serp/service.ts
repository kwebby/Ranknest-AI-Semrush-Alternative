/**
 * SERP service — fetch one live results page for any supported engine and
 * normalise it into a SerpReport.
 *
 * Without DataForSEO credentials it returns the demo report, so the analyzer and
 * the AI chat tool both stay usable before the user adds a key.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { aiModeSerp, amazonSerp, organicSerp, youtubeSerp, type SerpQuery } from "./api";
import { brainOfRequest, recordAnswerMention } from "@/lib/geo/mentions/local";
import { aiModeLive, checkAiModeLanguage } from "./aimode";
import type { AiModeDevice } from "./aimode-types";
import { aiModeSerpReport, demoSerpReport, toSerpReport } from "./mappers";
import type { SerpEngineKey, SerpReport } from "./types";
import type { RawSerpResult } from "./raw";

export type AnalyzeSerpOpts = {
  engine: SerpEngineKey;
  keyword: string;
  locationName?: string;
  languageCode?: string;
  /** Google AI Mode only (default desktop). */
  device?: AiModeDevice;
};

/**
 * Thrown before any DataForSEO call when Google AI Mode does not answer in the language asked for;
 * `message` is the user-facing explanation (lib/serp/aimode checkAiModeLanguage).
 */
export class AiModeLanguageError extends Error {
  readonly code = "ai_mode_language";
}

function fetchEngine(engine: SerpEngineKey, keyword: string, query: SerpQuery): Promise<RawSerpResult> {
  switch (engine) {
    case "bing":
      return organicSerp("bing", keyword, query);
    case "yahoo":
      return organicSerp("yahoo", keyword, query);
    case "baidu":
      return organicSerp("baidu", keyword, query);
    case "ai_mode":
      return aiModeSerp(keyword, query);
    case "youtube":
      return youtubeSerp(keyword, query);
    case "amazon":
      return amazonSerp(keyword, query);
    default:
      return organicSerp("google", keyword, query);
  }
}

export async function analyzeSerp(opts: AnalyzeSerpOpts): Promise<SerpReport> {
  const keyword = opts.keyword.trim();
  if (!keyword) throw new Error("empty_keyword");

  const engine = opts.engine;
  const locationName = opts.locationName?.trim() || "United States";
  const languageCode = opts.languageCode?.trim() || "en";
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials())) {
    return demoSerpReport(engine, keyword, locationName, languageCode, generatedAt);
  }

  if (engine === "ai_mode") {
    // Checked first: an unsupported language costs an error or an empty answer, never worth paying for.
    const language = await checkAiModeLanguage(languageCode);
    if (!language.ok) throw new AiModeLanguageError(language.message);
    const device: AiModeDevice = opts.device === "mobile" ? "mobile" : "desktop";
    const { answer, cost } = await aiModeLive({ keyword, locationName, languageCode: language.code, device });
    // Its mention of the property, if any, goes into the local mentions database. Started, not waited for.
    void brainOfRequest().then((brain) => recordAnswerMention(brain, { question: keyword, platform: "ai_mode", origin: "ai_mode", text: answer.markdown, sources: answer.references }));
    return aiModeSerpReport(answer, keyword, locationName, language.code, generatedAt, { device, cost });
  }

  const result = await fetchEngine(engine, keyword, { locationName, languageCode });
  const report = toSerpReport(engine, keyword, locationName, languageCode, generatedAt, result);
  // What DataForSEO said the task cost: shown after the run (the SERP Analyzer's cost badge, research's total).
  return typeof result.taskCost === "number" ? { ...report, cost: result.taskCost } : report;
}
