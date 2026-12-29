/**
 * Tracking.
 *
 * GET ?business=<id> every tracked keyword with its scans over time (your SoLV, ARP, ATRP, #1 points),
 * and the competitors seen in them (plus the followed ones) with their metrics on the same scans. Free.
 *
 * POST { business, queue, approved? } "Update all": each tracked keyword scanned again at its last
 * settings, as one paid order with one price. Without `approved` it answers { quote, plan } and sends
 * nothing. A keyword with a scan still running is left out of the order (and the price). Nothing here
 * runs on a timer.
 */
import { NextResponse } from "next/server";
import { PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { resumeGridRuns, startGridRun } from "@/lib/local/grid/runner";
import { HISTORY, planUpdate, trackingOf } from "@/lib/local/grid/tracking";
import type { GridQueue, GridRunData, NeighboursData } from "@/lib/local/grid/types";
import { bodyOf, checkApproval, checkBalance, identityOf, once, quoteOf } from "@/lib/local/paid";
import { getBusiness, getRun, latestRun, listRuns } from "@/lib/local/store";
import type { LocalRun, Place } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const businessId = new URL(req.url).searchParams.get("business") ?? "";
  const business = businessId ? await getBusiness(businessId) : null;
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await resumeGridRuns().catch(() => undefined);
  const runs = await listRuns(business.id, "grid");
  const data: Record<string, LocalRun<GridRunData>> = {};
  const perKeyword = new Map<string, number>();
  for (const r of runs) {
    if (r.status !== "done") continue;
    const k = r.label.trim().toLowerCase();
    const n = perKeyword.get(k) ?? 0;
    if (n >= HISTORY) continue;
    perKeyword.set(k, n + 1);
    const run = await getRun<GridRunData>(r.id);
    if (run?.data && Array.isArray(run.data.points)) data[r.id] = run;
  }
  const places: Record<string, Place> = {};
  const near = await latestRun<NeighboursData>(business.id, "neighbours");
  for (const p of near?.data?.places ?? []) places[p.cid] = p;
  const tracking = trackingOf({ cid: business.cid, tracked: business.keywords, watched: business.watched, runs, data, places });
  return NextResponse.json(tracking, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  if (business.lat === null || business.lng === null) return NextResponse.json({ error: "no_location", message: "Google gave this business no location, so it can't be scanned." }, { status: 400 });
  if (!business.keywords.length) return NextResponse.json({ error: "keywords", message: "No keywords are tracked yet." }, { status: 400 });
  const queue: GridQueue = body.queue === "live" ? "live" : "standard";
  const plan = planUpdate(business.keywords, await listRuns(business.id, "grid"), queue);
  if (!plan.items.length) return NextResponse.json({ error: "running", message: "Every tracked keyword has a scan running already." }, { status: 409 });
  const speed = queue === "live" ? "Live" : "Standard";
  const quote = quoteOf(
    plan.items.map((i) => ({ text: `“${i.keyword}”: ${i.points} Google Maps searches (${i.size} × ${i.size}, ${i.radiusKm} km), ${speed}`, price: i.price })),
    PRICES_CHECKED,
  );
  if (body.approved === undefined) return NextResponse.json({ quote, plan });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  let report!: (r: { started: { keyword: string; runId: string }[]; skipped: { keyword: string; why: string }[] }) => void;
  const reported = new Promise<Parameters<typeof report>[0]>((r) => (report = r));
  const identity = `local-update-all:${identityOf({ business: business.id, items: plan.items, queue })}`;
  const { promise, joined } = once(identity, async () => {
    const started: { keyword: string; runId: string }[] = [];
    const skipped = [...plan.skipped];
    const finished: Promise<void>[] = [];
    // One keyword after another: each run is written before its searches are sent.
    for (const i of plan.items) {
      try {
        const s = await startGridRun({ business, keyword: i.keyword, size: i.size, radiusKm: i.radiusKm, shape: i.shape, queue, languageCode: "en", approved: i.price });
        started.push({ keyword: i.keyword, runId: s.run.id });
        finished.push(s.finished);
      } catch (err) {
        const m = String((err as Error)?.message ?? err);
        skipped.push({ keyword: i.keyword, why: m === "already_running" ? "a scan of it started meanwhile" : `it didn't start (${m.slice(0, 80)}); nothing was bought for it` });
      }
    }
    report({ started, skipped });
    await Promise.all(finished);
  });
  promise.catch(() => report({ started: [], skipped: plan.items.map((i) => ({ keyword: i.keyword, why: "it didn't start; nothing was bought for it" })) }));
  if (joined) return NextResponse.json({ error: "running", message: "This update is already running." }, { status: 409 });
  return NextResponse.json(await reported);
}
