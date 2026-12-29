/**
 * Businesses near this one in its category (DataForSEO Business Listings search, Live).
 *
 * GET ?business=<id> the latest search's places (free).
 *
 * POST { business, radiusKm, category?, limit?, approved? } one paid search. Without `approved` it
 * answers { quote } (the most it can cost: the call plus every business it may return) and sends
 * nothing. The run is written before sending and keeps every place found.
 */
import { NextResponse } from "next/server";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { BUSINESS_LISTINGS_PRICE, PRICES_CHECKED, roundUsd } from "@/lib/dataforseo/prices";
import { categoryIdOf, parseListings } from "@/lib/local/grid/parse";
import type { NeighboursData } from "@/lib/local/grid/types";
import { recordLocalRun } from "@/lib/local/brain";
import { bodyOf, checkApproval, checkBalance, identityOf, once, own, quoteOf } from "@/lib/local/paid";
import { getBusiness, latestRun, startRun, updateRun } from "@/lib/local/store";

export const runtime = "nodejs";

/** DataForSEO takes at most seven decimals. */
const seven = (n: number): number => Math.round(n * 1e7) / 1e7;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const businessId = new URL(req.url).searchParams.get("business") ?? "";
  if (!businessId) return NextResponse.json({ error: "business is required" }, { status: 400 });
  const run = await latestRun<NeighboursData>(businessId, "neighbours");
  return NextResponse.json({ run }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  if (business.lat === null || business.lng === null) return NextResponse.json({ error: "no_location", message: "Google gave this business no location." }, { status: 400 });
  const category = (typeof body.category === "string" && body.category.trim() ? body.category.trim() : (business.category ?? "")).slice(0, 80);
  const categoryId = categoryIdOf(category);
  if (!categoryId) return NextResponse.json({ error: "category", message: "Pick a category to search." }, { status: 400 });
  const radiusKm = Math.min(50, Math.max(1, Math.round(Number(body.radiusKm) || 5)));
  const limit = Math.min(100, Math.max(10, Math.round(Number(body.limit) || 50)));

  const quote = quoteOf(
    [
      { text: "1 Business Listings search, Live", price: BUSINESS_LISTINGS_PRICE.perTask },
      { text: `Up to ${limit} businesses`, price: roundUsd(limit * BUSINESS_LISTINGS_PRICE.perItem) },
    ],
    PRICES_CHECKED,
  );
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  const order = { business: business.id, categoryId, radiusKm, limit };
  const { promise } = once(`local-neighbours:${identityOf(order)}`, async () => {
    const empty: NeighboursData = { radiusKm, category, total: null, places: [] };
    const run = await startRun<NeighboursData>(business.id, "neighbours", category, empty);
    if (!run) throw new Error("db_unavailable");
    // Owned while it runs, so opening the business elsewhere doesn't mark it stopped.
    const release = own(run.id);
    try {
      const task = await dfsLiveTask("/business_data/business_listings/search/live", {
        categories: [categoryId],
        location_coordinate: `${seven(business.lat!)},${seven(business.lng!)},${radiusKm}`,
        limit,
        order_by: ["rating.votes_count,desc"],
      });
      if (task.statusCode >= 40000 && task.statusCode !== 40102) {
        await updateRun(run.id, { status: "failed", cost: task.cost, note: `DataForSEO: ${task.statusCode} ${task.statusMessage}`.trim() });
        return { error: `DataForSEO refused the search: ${task.statusMessage || task.statusCode}.`, cost: task.cost };
      }
      const { total, places } = parseListings(task.result);
      const data: NeighboursData = { radiusKm, category, total, places: places.filter((p) => p.cid !== business.cid) };
      const done = await updateRun(run.id, { data, cost: task.cost ?? quote.price, status: "done", summary: { count: data.places.length, radiusKm, category } });
      // The Brain remembers it (lib/local/brain).
      if (done) recordLocalRun(run.id);
      return { run: done ?? { ...run, data }, cost: task.cost ?? quote.price };
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 200);
      await updateRun(run.id, { status: "failed", note: `${message}. It may have been charged.` });
      return { error: `The search failed: ${message}. It may have been charged.` };
    } finally {
      release();
    }
  });
  try {
    const reply = await promise;
    return "error" in reply ? NextResponse.json({ error: "dataforseo", message: reply.error }, { status: 502 }) : NextResponse.json(reply);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    return NextResponse.json({ error: message, message: message === "db_unavailable" ? "Couldn't save the search: the database isn't ready. Nothing was bought." : message }, { status: 503 });
  }
}
