/**
 * POST /api/serp — fetch one live results page for the chosen engine.
 *
 * Unlike the other research tools this one does NOT write history here: the SERP
 * is only worth saving once the AI pass has run, which /api/serp/analyze does.
 */

import { NextResponse, type NextRequest } from "next/server";
import { AiModeLanguageError, analyzeSerp } from "@/lib/serp/service";
import { SERP_ENGINES, type SerpEngineKey } from "@/lib/serp/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENGINES: SerpEngineKey[] = SERP_ENGINES.map((e) => e.key);

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const keyword = String(body.keyword ?? "").trim();
  if (!keyword) return NextResponse.json({ error: "empty_keyword" }, { status: 400 });

  const engine = ENGINES.includes(body.engine as SerpEngineKey) ? (body.engine as SerpEngineKey) : "google";

  try {
    const report = await analyzeSerp({
      engine,
      keyword,
      locationName: body.locationName ? String(body.locationName) : undefined,
      languageCode: body.languageCode ? String(body.languageCode) : undefined,
      device: body.device === "mobile" ? "mobile" : "desktop",
    });
    return NextResponse.json(report);
  } catch (err) {
    // Refused before anything was spent: the page shows the reason (and the languages that work).
    if (err instanceof AiModeLanguageError) return NextResponse.json({ error: "ai_mode_language", message: err.message }, { status: 422 });
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
