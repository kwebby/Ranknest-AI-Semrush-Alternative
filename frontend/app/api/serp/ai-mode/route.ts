/**
 * GET /api/serp/ai-mode?keyword=…&location=…&language=…&device=… — what the SERP Analyzer asks before
 * it offers to pay for a Google AI Mode answer, and costs nothing:
 *
 *   { configured, language, price, priceChecked, saved }
 *
 * `language` is lib/serp/aimode checkAiModeLanguage (an unsupported language is explained, not paid
 * for), `price` the Live list price from lib/dataforseo/prices, and `saved` the newest saved answer for
 * the same keyword, market and device from the last day — which the page offers to open free instead.
 * Without a DataForSEO login (`configured: false`) the page shows the sample answer, which spends nothing.
 */

import { NextResponse, type NextRequest } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { GOOGLE_AI_MODE_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { findHistoryRun } from "@/lib/history/store";
import { checkAiModeLanguage } from "@/lib/serp/aimode";
import type { SerpReport } from "@/lib/serp/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A saved answer this old or newer is offered free; AI Mode's answer changes from day to day. */
const FRESH_MS = 86_400_000;

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const keyword = (p.get("keyword") ?? "").trim();
  const location = (p.get("location") ?? "").trim() || "United States";
  const device = p.get("device") === "mobile" ? "mobile" : "desktop";
  const [configured, language] = await Promise.all([hasDataForSeoCredentials().catch(() => false), checkAiModeLanguage(p.get("language") ?? "en")]);

  let saved: { id: string; at: string } | null = null;
  if (keyword && language.ok) {
    // The newest run of exactly this lookup — a newer run on the other device or market never hides it.
    const row = await findHistoryRun("serp", keyword, { scope: await activeScope(p.get("property")), engine: "ai_mode", location, language: language.code, device }).catch(() => null);
    const report = (row?.data as { report?: SerpReport } | null)?.report;
    const fresh = row && Date.now() - new Date(row.createdAt).getTime() < FRESH_MS;
    // Only a real answer (never the sample) for exactly this market and device stands in for a new one.
    if (fresh && report?.aiMode && !report.demo && report.locationName === location && report.languageCode === language.code && (report.device ?? "desktop") === device) {
      saved = { id: row.id, at: row.createdAt };
    }
  }

  return NextResponse.json({ configured, language, price: GOOGLE_AI_MODE_PRICE.live, priceChecked: PRICES_CHECKED, saved });
}
