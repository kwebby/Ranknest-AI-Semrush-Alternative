import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { llmModels, type LlmModel } from "@/lib/dataforseo/llm";
import type { LlmAnswerProvider } from "@/lib/dataforseo/prices";
import { cheapestWebModel } from "@/lib/geo/visibility/models";
import { PROVIDERS, fallbackModels, isAiModeProvider, type ProviderId } from "@/lib/geo/ai-responses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Model lists change rarely and the picker asks for them on every mount, so they are
 * memoised per provider for 10 minutes. The cache hangs off globalThis to survive a
 * dev-server hot reload; `?refresh=1` bypasses it.
 */
const globalScope = globalThis as typeof globalThis & {
  __llmModelCache?: Map<string, { at: number; models: LlmModel[] }>;
};
const cache = (globalScope.__llmModelCache ??= new Map<string, { at: number; models: LlmModel[] }>());

const TTL_MS = 600_000;

/**
 * The model the picker starts on: the cheapest web-searching one (lib/geo/visibility/models — the
 * choice AI chat and research make too), never simply the first listed, which for Claude is Sonnet or
 * Opus (an Opus web-search answer is ~$0.55). The user can still pick any model.
 */
const defaultOf = (provider: ProviderId, models: LlmModel[]): string =>
  cheapestWebModel(provider as LlmAnswerProvider, models) ?? models[0]?.name ?? "";

/** GET /api/geo/ai-responses/models?provider=…&refresh=1 → { provider, models, default }. */
export async function GET(req: NextRequest) {
  const provider = req.nextUrl.searchParams.get("provider") as ProviderId;
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  if (!PROVIDERS.includes(provider)) return NextResponse.json({ error: "bad_provider" }, { status: 400 });
  // Google AI Mode has no models to choose from (it is Google Search): nothing to look up.
  if (isAiModeProvider(provider)) return NextResponse.json({ provider, models: fallbackModels(provider), fixed: true });

  if (!(await hasDataForSeoCredentials()))
    return NextResponse.json({ provider, models: fallbackModels(provider), default: defaultOf(provider, fallbackModels(provider)), demo: true });

  const cached = cache.get(provider);
  if (!refresh && cached && Date.now() - cached.at < TTL_MS)
    return NextResponse.json({ provider, models: cached.models, default: defaultOf(provider, cached.models), cached: true });

  try {
    const models = await llmModels(provider);
    cache.set(provider, { at: Date.now(), models });
    return NextResponse.json({ provider, models, default: defaultOf(provider, models) });
  } catch (err) {
    // a failed lookup still has to leave the picker usable
    return NextResponse.json({
      provider,
      models: fallbackModels(provider),
      default: defaultOf(provider, fallbackModels(provider)),
      demo: true,
      message: (err as Error).message,
    });
  }
}
