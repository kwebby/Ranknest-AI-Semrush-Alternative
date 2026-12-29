/**
 * Map grid scans.
 *
 * GET ?business=<id>[&keyword=] the business's grid scans, newest first, without their data. Runs a
 * restart left behind are settled first (queued ones carry on collecting, for free).
 *
 * POST { business, keyword, size, radiusKm, shape, queue, approved? } one Google Maps search per point
 * (paid). The keyword is added to the business's tracked keywords when the scan starts. Without `approved` it answers { quote } and sends nothing. With it: the price is checked
 * again, then the balance; an identical scan already running is joined, not bought twice; the run is
 * written before anything is sent and answers { run } at once. GET /api/local/grid/<id> follows it.
 */
import { NextResponse } from "next/server";
import { GOOGLE_MAPS_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { clampRadius, isGridSize } from "@/lib/local/grid/geometry";
import { ordersInFlight, resumeGridRuns, startGridRun } from "@/lib/local/grid/runner";
import { track } from "@/lib/local/grid/track";
import type { GridQueue, GridRunData, GridShape } from "@/lib/local/grid/types";
import { bodyOf, checkApproval, checkBalance, identityOf, once, quoteOf } from "@/lib/local/paid";
import { getBusiness, listRuns } from "@/lib/local/store";
import type { LocalRun } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const businessId = q.get("business") ?? "";
  if (!businessId) return NextResponse.json({ error: "business is required" }, { status: 400 });
  await resumeGridRuns().catch(() => undefined);
  const keyword = q.get("keyword");
  const runs = (await listRuns(businessId, "grid")).filter((r) => keyword === null || r.label === keyword);
  return NextResponse.json({ runs });
}

const QUEUE_WORD: Record<GridQueue, string> = { standard: "Standard, within 45 minutes", live: "Live" };

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  if (business.lat === null || business.lng === null) return NextResponse.json({ error: "no_location", message: "Google gave this business no location, so it can't be scanned." }, { status: 400 });
  const keyword = typeof body.keyword === "string" ? body.keyword.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (!keyword) return NextResponse.json({ error: "keyword", message: "Pick a keyword to scan." }, { status: 400 });
  const size = Number(body.size);
  if (!isGridSize(size)) return NextResponse.json({ error: "size", message: "Pick a grid size: 3, 5, 7, 9, 11 or 13." }, { status: 400 });
  const radius = Number(body.radiusKm);
  if (!Number.isFinite(radius) || radius <= 0) return NextResponse.json({ error: "radius", message: "Pick a radius." }, { status: 400 });
  const radiusKm = clampRadius(radius);
  const shape: GridShape = body.shape === "circle" ? "circle" : "square";
  const queue: GridQueue = body.queue === "live" ? "live" : "standard";
  const languageCode = typeof body.language === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(body.language) ? body.language : "en";

  const points = size * size;
  const quote = quoteOf([{ text: `${points} Google Maps searches, ${QUEUE_WORD[queue]}`, price: points * GOOGLE_MAPS_PRICE[queue] }], PRICES_CHECKED);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  const identity = `local-grid:${identityOf({ business: business.id, keyword: keyword.toLowerCase(), size, radiusKm, shape, queue, languageCode })}`;
  // Always add to tracking: a keyword scanned is tracked from now on (free, before anything is sent).
  await track(business, [keyword]).catch(() => undefined);
  const { promise, joined } = once(identity, async () => {
    const started = startGridRun({ business, keyword, size, radiusKm, shape, queue, languageCode, approved: Number(body.approved) });
    ordersInFlight.set(identity, started.then((s) => s.run));
    try {
      await (await started).finished;
    } finally {
      ordersInFlight.delete(identity);
    }
  });
  promise.catch(() => undefined);
  try {
    const run = (await ordersInFlight.get(identity)) as LocalRun<GridRunData> | undefined;
    if (!run) throw new Error("db_unavailable");
    const { data: _d, ...rest } = run;
    return NextResponse.json({ run: rest, joined, quote });
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    if (message === "already_running") {
      // No `quote` in this reply: the page reads a 409 with a quote as a changed price.
      return NextResponse.json(
        { error: "already_running", message: `A scan of “${keyword}” is still running for this business, so this one wasn't started and nothing was bought. Wait for it to finish, then scan again.` },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: message, message: message === "db_unavailable" ? "Couldn't save the scan: the database isn't ready. Nothing was bought." : `The scan didn't start: ${message.slice(0, 160)}. Nothing was bought.` },
      { status: 503 },
    );
  }
}
