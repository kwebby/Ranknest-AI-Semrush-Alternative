/**
 * A competitor's full Google Business Profile (DataForSEO My Business Info, Live): rating distribution,
 * what reviews talk about, attributes, hours and popular times.
 *
 * GET ?business=<id>&cid=<cid> the latest profile bought for that place, or null (free).
 * GET ?business=<id> which places have one, and when it was bought.
 *
 * POST { business, cid, approved? } one paid profile. Without `approved` it answers { quote } and sends
 * nothing. The run is written before sending.
 */
import { NextResponse } from "next/server";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { BUSINESS_INFO_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { parseBusinessInfo, type ProfileDetails } from "@/lib/local/grid/parse";
import { recordLocalRun } from "@/lib/local/brain";
import { bodyOf, checkApproval, checkBalance, identityOf, once, own, quoteOf } from "@/lib/local/paid";
import { getBusiness, getRun, listRuns, startRun, updateRun } from "@/lib/local/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type InfoData = { cid: string; details: ProfileDetails | null };

const CID = /^[\w:.-]{1,40}$/;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const businessId = q.get("business") ?? "";
  if (!businessId) return NextResponse.json({ error: "business is required" }, { status: 400 });
  const runs = (await listRuns(businessId, "info")).filter((r) => r.status === "done" && typeof r.summary?.cid === "string");
  const cid = q.get("cid");
  if (cid === null) {
    const checked: Record<string, string> = {};
    for (const r of runs) checked[String(r.summary!.cid)] ??= r.finishedAt ?? r.createdAt;
    return NextResponse.json({ checked });
  }
  const hit = runs.find((r) => r.summary!.cid === cid);
  const run = hit ? await getRun<InfoData>(hit.id) : null;
  return NextResponse.json({ details: run?.data?.details ?? null, at: run ? (run.finishedAt ?? run.createdAt) : null }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't here any more." }, { status: 404 });
  const cid = typeof body.cid === "string" ? body.cid.trim() : "";
  if (!CID.test(cid)) return NextResponse.json({ error: "cid", message: "Pick a business on the map first." }, { status: 400 });
  const name = (typeof body.name === "string" ? body.name.trim() : "").slice(0, 200) || `Place ${cid}`;

  const quote = quoteOf([{ text: "1 Google Business Profile, Live", price: BUSINESS_INFO_PRICE.live }], PRICES_CHECKED);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  const { promise } = once(`local-info:${identityOf({ business: business.id, cid })}`, async () => {
    const run = await startRun<InfoData>(business.id, "info", name, { cid, details: null });
    if (!run) throw new Error("db_unavailable");
    // Owned while it runs, so opening the business elsewhere doesn't mark it stopped.
    const release = own(run.id);
    try {
      const task = await dfsLiveTask("/business_data/google/my_business_info/live", {
        keyword: `cid:${cid}`,
        location_name: business.locationName || "United States",
        language_code: "en",
      });
      if (task.statusCode >= 40000) {
        await updateRun(run.id, { status: "failed", cost: task.cost, note: `DataForSEO: ${task.statusCode} ${task.statusMessage}`.trim() });
        return { error: task.statusCode === 40102 ? "Google has no profile for this place." : `DataForSEO refused it: ${task.statusMessage || task.statusCode}.` };
      }
      const details = parseBusinessInfo(task.result);
      await updateRun(run.id, { data: { cid, details }, cost: task.cost ?? quote.price, status: details ? "done" : "failed", note: details ? null : "Google returned no profile.", summary: { cid, name: details?.place.name ?? name } });
      // The Brain remembers it (lib/local/brain): the profile's numbers, never its description or topics.
      if (details) recordLocalRun(run.id);
      return details ? { details, at: new Date().toISOString(), cost: task.cost ?? quote.price } : { error: "Google returned no profile for this place." };
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 200);
      await updateRun(run.id, { status: "failed", note: `${message}. It may have been charged.` });
      return { error: `It failed: ${message}. It may have been charged.` };
    } finally {
      release();
    }
  });
  try {
    const reply = await promise;
    return "error" in reply ? NextResponse.json({ error: "dataforseo", message: reply.error }, { status: 502 }) : NextResponse.json(reply);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    return NextResponse.json({ error: message, message: message === "db_unavailable" ? "Couldn't save it: the database isn't ready. Nothing was bought." : message }, { status: 503 });
  }
}
