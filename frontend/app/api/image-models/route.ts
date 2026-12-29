import { type NextRequest, NextResponse } from "next/server";
import { listImageModels } from "@/lib/ai/image-models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * GET /api/image-models → every image model that can take a reference image, grouped by
 * provider, with a normalised per-image price.
 *
 * First call of the day fetches OpenRouter's catalogue (a few seconds); after that it is
 * served from a day-long disk cache.
 */
export async function GET(req: NextRequest) {
  const all = req.nextUrl.searchParams.get("all") === "1";
  const { models, openaiConfigured, openrouterConfigured, stale } = await listImageModels({
    referenceOnly: !all,
  });

  const groups = [
    { provider: "openai", label: "OpenAI", configured: openaiConfigured, models: models.filter((m) => m.provider === "openai") },
    { provider: "openrouter", label: "OpenRouter", configured: openrouterConfigured, models: models.filter((m) => m.provider === "openrouter") },
  ];

  return NextResponse.json({
    groups,
    stale,
    note: stale ? "Couldn't reach OpenRouter — showing OpenAI models only." : undefined,
  });
}
