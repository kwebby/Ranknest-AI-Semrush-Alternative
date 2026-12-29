import { type NextRequest, NextResponse } from "next/server";
import { marketOf } from "@/lib/geo/visibility/service";
import { discardHeldLookup, heldLookups, saveHeldLookup, wouldLose } from "@/lib/geo/fanout/held";
import { cardToken } from "@/lib/geo/fanout/paid";
import { answerPaid, approvedOf, cardOf, ownerOf } from "@/lib/geo/fanout/paidHttp";
import { enginesOf, quoteFanout, runFanout } from "@/lib/geo/fanout/service";
import { bad, fanoutContext, marketFor } from "@/lib/geo/fanout/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A web-searching answer can take up to two minutes; the engines run side by side.
export const maxDuration = 300;

/**
 * GET /api/geo/query-fan-out/answer?engines=chatgpt,gemini,…&keyword=&locationName=&languageCode= → the price card
 * (per engine and total) and the market it is for: the one asked for (validated as the run validates
 * it), else the property's newest AI Visibility run's. The card sends that market back with the run,
 * and its token (`card`). Free.
 *
 * GET …?held=1 → this site's paid lookups that are running, or waiting to be saved or discarded. Free.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    if (p.get("held") === "1") {
      const owner = ownerOf(ctx);
      return NextResponse.json({ property: ctx.property, held: owner ? heldLookups(owner) : [] });
    }
    const engines = enginesOf(p.get("engines"));
    const market = p.get("locationName") || p.get("languageCode") ? marketOf({ locationName: p.get("locationName"), languageCode: p.get("languageCode") }) : await marketFor(ctx.set);
    return NextResponse.json({ quote: await quoteFanout(engines, { keyword: p.get("keyword") ?? "", market }), market, card: cardToken() });
  } catch (err) {
    return answerPaid(err);
  }
}

/**
 * POST /api/geo/query-fan-out/answer { property, keyword, engines, approvedHigh, approvedAi, card } →
 * ask each engine for the keyword, AFTER the user approved the card: `approvedHigh` is the DataForSEO
 * total shown (re-priced here; a stale card is refused with nothing sent), `approvedAi` the AI call. If
 * the same lookup is running, or has finished since that card was shown, the answer is that one
 * (`joined`), and nothing more is paid.
 *
 *   { property, action: "save", runId }                     save its paid answers again. Free
 *   { property, action: "discard", runId, confirmed: true } discard them for good. Free. Without
 *                                                           `confirmed`, it only says what would be lost
 *
 * Both only touch a lookup this property owns. They come before the paid code, and any other action is
 * refused, so neither can ever buy anything.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  const { action } = body;
  if (action !== undefined && action !== "save" && action !== "discard") return bad("unknown_action", "Unknown action. Nothing was sent.");
  try {
    const ctx = await fanoutContext(body.property, { change: true });
    const owner = ownerOf(ctx);
    if (!owner) return bad("no_property", "Pick a property in the header first: the answers are checked for its brand.");
    if (action) {
      const runId = String(body.runId ?? "");
      if (action === "save") return NextResponse.json({ ok: true, ...(await saveHeldLookup(owner, runId)), held: heldLookups(owner) });
      const lose = wouldLose(owner, runId);
      if (body.confirmed !== true) return bad("not_confirmed", "Nothing was discarded. Discarding these paid answers can't be undone.", 409, { lose });
      await discardHeldLookup(owner, runId);
      return NextResponse.json({ ok: true, held: heldLookups(owner) });
    }
    // Everything below here is paid for. The set's brand and market are part of what's bought: fanoutContext
    // refuses when it can't be read.
    const { set } = ctx;
    const market = body.locationName || body.languageCode ? marketOf(body) : await marketFor(set);
    const out = await runFanout({
      scope: ctx.scope,
      property: owner.property,
      target: ctx.ownTarget,
      brand: set?.brand ?? null,
      keyword: String(body.keyword ?? ""),
      engines: enginesOf(body.engines),
      market,
      approvedHigh: Number(body.approvedHigh) || 0,
      approvedAi: body.approvedAi === true,
      card: cardOf(body.card),
      approved: approvedOf(body),
    });
    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    return answerPaid(err);
  }
}
