import { type NextRequest, NextResponse } from "next/server";
import { discardOpportunities, finishOpportunities, heldAnalyses, kbOf, keepOpportunities, opportunityPlan, runCoverage, runOpportunities } from "@/lib/geo/fanout/analyze";
import { ANALYZE_MAX_TOKENS, planTokens } from "@/lib/geo/fanout/opportunities";
import { backfillStatus, latestOpportunities } from "@/lib/geo/fanout/store";
import { fanoutAi } from "@/lib/geo/fanout/service";
import { cardToken } from "@/lib/geo/fanout/paid";
import { answerPaid, approvedOf, cardOf, ownerOf } from "@/lib/geo/fanout/paidHttp";
import { bad, fanoutContext } from "@/lib/geo/fanout/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/geo/query-fan-out/opportunities?property=… → the latest Knowledge Base coverage run, the
 * latest AI analysis, what "Analyze with AI" would send now (its AI calls), and any analysis that
 * stopped part-way (`held`). Free.
 *
 * `kb` is the Knowledge Base the search uses: the property's own, or the same website's built under
 * another form of its property (`insteadOf` says so). `engines` names the AIs each searched query came
 * from, by its key, so every query on the page says which AI ran it.
 */
export async function GET(req: NextRequest) {
  try {
    // Not a plain read: opportunityPlan reads the table, which deletes the oldest searches past the limit
    // (../route.ts). So this keeps the default, which refuses a site that can't be checked.
    const ctx = await fanoutContext(req.nextUrl.searchParams.get("property"));
    const owner = ownerOf(ctx);
    const held = owner ? heldAnalyses(owner) : [];
    // The one-time copy of earlier AI Visibility checks first: until it is done the page takes its steps
    // (POST /api/geo/query-fan-out action "backfill") instead of saying there is nothing to analyze.
    const backfill = await backfillStatus(ctx.scope);
    if (!backfill.done) return NextResponse.json({ property: ctx.property, site: ctx.ownTarget, backfill, held, card: cardToken(), queries: 0, kb: { property: null, pages: 0 }, ai: { ready: false, label: "", plan: false }, coverage: null, opportunities: null, plan: { calls: 0, queries: 0, skipped: 0, tokens: 0, maxOut: ANALYZE_MAX_TOKENS } });
    const [{ plan, coverage, rows }, opportunities, kb, { ai }] = await Promise.all([
      opportunityPlan(ctx.scope),
      latestOpportunities(ctx.scope),
      kbOf(ctx.property),
      fanoutAi(),
    ]);
    return NextResponse.json({
      property: ctx.property,
      site: ctx.ownTarget,
      backfill,
      queries: rows.size,
      kb,
      ai,
      coverage,
      engines: Object.fromEntries((coverage?.rows ?? []).map((r) => [r.key, rows.get(r.key)?.engines ?? []] as const)),
      opportunities,
      held,
      card: cardToken(),
      plan: { calls: plan.calls, queries: plan.queries, skipped: plan.skipped, tokens: planTokens(plan, ctx.ownTarget || ctx.property || ""), maxOut: ANALYZE_MAX_TOKENS },
    });
  } catch (err) {
    return answerPaid(err);
  }
}

const ACTIONS = ["coverage", "keep", "discard", "analyze", "finish"];

/**
 * POST /api/geo/query-fan-out/opportunities { property, … }
 *   { action: "coverage" }                         search every fan-out query in the Knowledge Base (free)
 *   { action: "keep", id }                         keep what a stopped analysis found, without the rest (free)
 *   { action: "discard", id, confirmed: true }     discard a stopped analysis for good (free)
 *   { action: "analyze", approvedCalls, approvedTokens, approvedModel, card }
 *                                                  the AI step, after the user approved what its price
 *                                                  question showed. Anything dearer is refused
 *   { action: "finish", id, approvedCalls, approvedTokens, approvedModel }
 *                                                  only the AI calls a stopped analysis still needs, after
 *                                                  the user approved them in the same way
 *
 * The free ones come first, and an action that isn't here is refused. General isn't a site: with none
 * selected, everything is refused and nothing is sent.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  if (!ACTIONS.includes(String(body.action))) return bad("unknown_action", "Unknown action. Nothing was sent.");
  try {
    const ctx = await fanoutContext(body.property, { change: true });
    const owner = ownerOf(ctx);
    if (!owner) return bad("no_property", "Pick a property first: the analysis is about its site. Nothing was sent.");
    const id = String(body.id ?? "");
    if (body.action === "keep") return NextResponse.json({ ok: true, opportunities: await keepOpportunities(owner, id) });
    if (body.action === "discard") {
      if (body.confirmed !== true) {
        const work = heldAnalyses(owner).find((w) => w.id === id);
        return bad("not_confirmed", "Nothing was discarded. Discarding this paid analysis can't be undone.", 409, { lose: work ? { calls: work.made, opportunities: work.opportunities.length, cutOff: work.cutOff } : null });
      }
      await discardOpportunities(owner, id);
      return NextResponse.json({ ok: true, held: heldAnalyses(owner) });
    }
    if (body.action === "coverage") return NextResponse.json({ ok: true, coverage: await runCoverage(ctx.scope, ctx.property) });
    if (body.action === "analyze") {
      const { ai, complete } = await fanoutAi();
      const { joined, ...analysis } = await runOpportunities({ scope: ctx.scope, property: owner.property, site: ctx.ownTarget, approvedCalls: Number(body.approvedCalls), card: cardOf(body.card), approved: approvedOf(body), ai, complete });
      return NextResponse.json({ ok: true, opportunities: analysis, ...(joined ? { joined } : {}) });
    }
    if (body.action === "finish") {
      const { ai, complete } = await fanoutAi();
      const { joined, ...analysis } = await finishOpportunities(owner, id, { approvedCalls: Number(body.approvedCalls), approved: approvedOf(body), ai, complete });
      return NextResponse.json({ ok: true, opportunities: analysis, ...(joined ? { joined } : {}) });
    }
    return bad("unknown_action", "Unknown action. Nothing was sent.");
  } catch (err) {
    return answerPaid(err);
  }
}
