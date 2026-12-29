/**
 * GET /api/flow/research/cost?depth=quick|deep — what the canvas's research card says before AI Flow
 * researches a topic (a research node, a document written without wired research, the SEO panel's
 * Analyze, the Planner's document). Free, spends nothing:
 *
 *   { dataforseo, aiModel, depth, results, read, spend }
 *
 * `spend` is lib/flow/research researchQuote(depth) — researchSpend for the models research will ask, the
 * same words and prices AI chat's research cards
 * use. Without a DataForSEO login (`dataforseo: false`) research runs on free web results and the
 * canvas asks nothing; with one, it asks, and POST /api/flow/job only spends with `paid: true`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { aiConfigured } from "@/lib/ai/provider";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { RESEARCH_PAGES, researchQuote, researchSpend } from "@/lib/flow/research";
import type { Depth } from "@/lib/flow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  // The canvas researches at quick or deep (the job route's own mapping); anything else is deep.
  const depth: Depth = req.nextUrl.searchParams.get("depth") === "quick" ? "quick" : "deep";
  const [dataforseo, aiModel] = await Promise.all([hasDataForSeoCredentials().catch(() => false), aiConfigured().catch(() => false)]);
  const { results, read } = RESEARCH_PAGES[depth];
  // The models are only looked up (a free GET, cached) when there is a login and so a card to show.
  const spend = dataforseo ? await researchQuote(depth) : researchSpend(depth);
  return NextResponse.json({ dataforseo, aiModel, depth, results, read, spend });
}
