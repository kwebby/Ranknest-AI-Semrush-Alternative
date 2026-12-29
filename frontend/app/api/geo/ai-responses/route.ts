import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { llmResponse } from "@/lib/dataforseo/llm";
import { AI_MODE_MODEL, PROVIDERS, demoAnswer, isAiModeProvider, type ProviderId } from "@/lib/geo/ai-responses";
import { aiModeMarket, aiModeToAnswer } from "@/lib/geo/ai-mode-answer";
import { brainOfRequest, platformOfProvider, recordAnswerMention } from "@/lib/geo/mentions/local";
import { aiModeLive, checkAiModeLanguage } from "@/lib/serp/aimode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// a web-searching model can take well over a minute to answer
export const maxDuration = 180;

type AskBody = {
  provider?: unknown;
  model?: unknown;
  prompt?: unknown;
  webSearch?: unknown;
  temperature?: unknown;
  /* Google AI Mode only */
  location?: unknown;
  language?: unknown;
  device?: unknown;
};

/**
 * Google AI Mode's answer: a SERP call (lib/serp/aimode, $0.004 Live), not an LLM. The language is
 * checked first and an unsupported one refused (422, with the reason) before anything is spent.
 */
async function askAiMode(body: AskBody, prompt: string) {
  const location = String(body.location ?? "").trim() || "United States";
  const device = body.device === "mobile" ? "mobile" : "desktop";
  const language = await checkAiModeLanguage(String(body.language ?? "") || "en");
  if (!language.ok) return NextResponse.json({ error: "ai_mode_language", message: language.message }, { status: 422 });
  const where = { location, language: language.code, device } as const;

  if (!(await hasDataForSeoCredentials())) {
    return NextResponse.json({ answer: { ...demoAnswer("ai_mode", prompt, AI_MODE_MODEL), market: aiModeMarket(where) }, demo: true });
  }
  try {
    const { answer, cost } = await aiModeLive({ keyword: prompt, locationName: location, languageCode: language.code, device });
    const shaped = aiModeToAnswer(answer, cost, where);
    void recordAnswerMention(await brainOfRequest(), { question: prompt, platform: "ai_mode", origin: "responses", text: shaped.answer, sources: shaped.sources });
    return NextResponse.json({ answer: shaped });
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}

/**
 * POST /api/geo/ai-responses → { answer } — one assistant, one prompt.
 * The page fires one request per selected provider so a slow model never blocks the
 * others. Without DataForSEO credentials this answers the sample response instead.
 */
export async function POST(req: NextRequest) {
  let body: AskBody = {};
  try {
    body = (await req.json()) as AskBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const provider = body.provider as ProviderId;
  const model = String(body.model ?? "").trim();
  const prompt = String(body.prompt ?? "").trim();
  if (!PROVIDERS.includes(provider)) return NextResponse.json({ error: "bad_provider" }, { status: 400 });
  if (!prompt) return NextResponse.json({ error: "empty_prompt" }, { status: 400 });
  if (isAiModeProvider(provider)) return askAiMode(body, prompt);
  if (!model) return NextResponse.json({ error: "no_model" }, { status: 400 });

  if (!(await hasDataForSeoCredentials()))
    return NextResponse.json({ answer: demoAnswer(provider, prompt, model), demo: true });

  try {
    const answer = await llmResponse(provider, {
      model,
      prompt,
      webSearch: typeof body.webSearch === "boolean" ? body.webSearch : undefined,
      temperature: typeof body.temperature === "number" ? body.temperature : undefined,
    });
    const platform = platformOfProvider(provider);
    if (platform) void recordAnswerMention(await brainOfRequest(), { question: prompt, platform, origin: "responses", text: answer.answer, sources: answer.sources });
    return NextResponse.json({ answer });
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
