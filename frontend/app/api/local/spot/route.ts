/**
 * Spot checks: every tracked keyword, searched on Google Maps from one place the user picked.
 *
 * GET ?business=<id> the latest spot checks with their results (free).
 *
 * POST { business, lat, lng, keywords?, queue, approved? } one Maps search per keyword (paid; the
 * business's tracked keywords when none are given). Without `approved` it answers { quote } and sends
 * nothing. With it: the price is checked again, then the balance; the keywords are added to tracking;
 * an identical order already running is joined; the run is written before anything is sent.
 */
import { NextResponse } from "next/server";
import { GOOGLE_MAPS_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { resumeGridRuns, startSpotRun } from "@/lib/local/grid/runner";
import { MAX_TRACKED, track, withTracked } from "@/lib/local/grid/track";
import type { GridQueue, GridRunData } from "@/lib/local/grid/types";
import { kmBetween } from "@/lib/local/place";
import { bodyOf, checkApproval, checkBalance, identityOf, once, quoteOf } from "@/lib/local/paid";
import { getBusiness, getRun, listRuns } from "@/lib/local/store";
import type { LocalRun, LocalRunKind } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SPOT = "spot" as LocalRunKind;
/** A spot farther than this from the business is almost certainly a mis-click. */
const MAX_KM = 100;

export async function GET(req: Request) {
  const businessId = new URL(req.url).searchParams.get("business") ?? "";
  if (!businessId) return NextResponse.json({ error: "business is required" }, { status: 400 });
  await resumeGridRuns().catch(() => undefined);
  const runs: LocalRun<GridRunData>[] = [];
  for (const r of (await listRuns(businessId, SPOT, 20)).filter((r) => r.status !== "failed")) {
    const run = await getRun<GridRunData>(r.id);
    if (run?.data && Array.isArray(run.data.points)) runs.push(run);
  }
  return NextResponse.json({ runs }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 85 || Math.abs(lng) > 180) {
    return NextResponse.json({ error: "spot", message: "Pick a spot on the map first." }, { status: 400 });
  }
  if (business.lat !== null && business.lng !== null && kmBetween({ lat: business.lat, lng: business.lng }, { lat, lng }) > MAX_KM) {
    return NextResponse.json({ error: "spot", message: `That spot is more than ${MAX_KM} km from the business. Pick one nearer.` }, { status: 400 });
  }
  const asked = Array.isArray(body.keywords) ? body.keywords.filter((k): k is string => typeof k === "string") : business.keywords;
  const keywords = withTracked([], asked).slice(0, MAX_TRACKED);
  if (!keywords.length) return NextResponse.json({ error: "keywords", message: "Add a keyword to track first." }, { status: 400 });
  const queue: GridQueue = body.queue === "live" ? "live" : "standard";
  const languageCode = typeof body.language === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(body.language) ? body.language : "en";

  const quote = quoteOf(
    [{ text: `${keywords.length} Google Maps search${keywords.length === 1 ? "" : "es"} from one spot, ${queue === "live" ? "Live" : "Standard, within 45 minutes"}`, price: keywords.length * GOOGLE_MAPS_PRICE[queue] }],
    PRICES_CHECKED,
  );
  if (body.approved === undefined) return NextResponse.json({ quote, keywords });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  // Always add to tracking.
  await track(business, keywords).catch(() => undefined);
  const order = { business: business.id, lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, keywords: keywords.map((k) => k.toLowerCase()), queue, languageCode };
  const started = new Map<string, Promise<LocalRun<GridRunData>>>();
  const identity = `local-spot:${identityOf(order)}`;
  const { promise, joined } = once(identity, async () => {
    const s = startSpotRun({ business, lat, lng, keywords, queue, languageCode, approved: Number(body.approved) });
    started.set(identity, s.then((x) => x.run));
    await (await s).finished;
  });
  promise.catch(() => undefined);
  if (joined) return NextResponse.json({ error: "running", message: "This spot check is already running." }, { status: 409 });
  try {
    const run = await started.get(identity)!;
    const { data: _d, ...rest } = run;
    return NextResponse.json({ run: rest, keywords });
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    return NextResponse.json({ error: message, message: message === "db_unavailable" ? "Couldn't save the check: the database isn't ready. Nothing was bought." : `The check didn't start: ${message.slice(0, 160)}. Nothing was bought.` }, { status: 503 });
  }
}
