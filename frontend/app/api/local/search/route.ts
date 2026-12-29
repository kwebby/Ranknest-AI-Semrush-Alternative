/**
 * POST { query, location, language?, approved? }: find a business on Google Maps (one Live Maps search,
 * paid). Without `approved` it answers { quote } and sends nothing. The places found aren't saved: the
 * user picks one, and POST /api/local/businesses adds it for free.
 */
import { NextResponse } from "next/server";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { GOOGLE_MAPS_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { placeOf } from "@/lib/local/place";
import { bodyOf, checkApproval, checkBalance, identityOf, once, quoteOf } from "@/lib/local/paid";
import type { Place } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const query = typeof body.query === "string" ? body.query.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const location = typeof body.location === "string" && body.location.trim() ? body.location.trim() : "United States";
  const language = typeof body.language === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(body.language) ? body.language : "en";
  if (query.length < 2) return NextResponse.json({ error: "query", message: "Type the business's name and its town." }, { status: 400 });

  const quote = quoteOf([{ text: "1 Google Maps search, Live", price: GOOGLE_MAPS_PRICE.live }], PRICES_CHECKED);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  const order = { query: query.toLowerCase(), location, language };
  const { promise } = once(`local-search:${identityOf(order)}`, () =>
    dfsLiveTask<{ items?: unknown[] }>("/serp/google/maps/live/advanced", { keyword: query, location_name: location, language_code: language, device: "desktop", depth: 20 }),
  );
  try {
    const task = await promise;
    if (task.statusCode >= 40000 && task.statusCode !== 40102) return NextResponse.json({ error: "dataforseo", message: task.statusMessage || "DataForSEO refused the search." }, { status: 502 });
    const places = (task.result[0]?.items ?? []).map(placeOf).filter((p): p is Place => !!p);
    // DataForSEO normally reports the cost; when it doesn't, the list price is shown as an estimate.
    return NextResponse.json({ places, cost: task.cost ?? quote.price, estimated: task.cost === null, location, language });
  } catch (err) {
    return NextResponse.json({ error: "dataforseo", message: `The search failed: ${(err as Error).message.slice(0, 200)}. It may have been charged.` }, { status: 502 });
  }
}
