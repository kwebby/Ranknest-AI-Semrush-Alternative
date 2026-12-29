/**
 * GET ?business=<id>: every review pulled for the business and its competitors (merged), who can be pulled as a
 * competitor, and pulls still being collected. Pulls the app stopped in the middle of are collected again (free:
 * they were paid for when sent). Nothing is sent. With &progress=1: only the running pulls' statuses, for asking
 * every few seconds.
 *
 * POST { business, own?: { mode, depth }, competitors?: [{ cid, mode, depth }], queue?, approved? }: a review pull
 * (paid, queued). Without `approved` it answers { quote } and sends nothing. Then, in order: the approved price
 * covers it, the balance covers it, an identical order already starting is joined, the run is written, the tasks
 * are sent and their ids saved, and collection carries on in the background.
 */
import { NextResponse } from "next/server";
import { PRICES_CHECKED } from "@/lib/dataforseo/prices";
import { bodyOf, checkApproval, checkBalance, identityOf, once, quoteOf } from "@/lib/local/paid";
import { getBusiness } from "@/lib/local/store";
import { labelOf, quoteLines } from "@/lib/local/reviews/order";
import { beginPull, resumePulls } from "@/lib/local/reviews/runner";
import { candidatesOf, orderOf, progressOf, pullsOf, replyFor } from "@/lib/local/reviews/service";
import { mergeRuns } from "@/lib/local/reviews/merge";
import type { ActivePull, PullData, Queue } from "@/lib/local/reviews/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("business") ?? "";
  if (!id) return NextResponse.json({ error: "business is required" }, { status: 400 });
  const business = await getBusiness(id);
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // ?progress=1, asked every few seconds while a pull is collected: statuses only, no reviews read.
  if (url.searchParams.get("progress") === "1") {
    const progress = await progressOf(business.id);
    if (progress.unowned) await resumePulls().catch(() => undefined);
    return NextResponse.json(progress);
  }
  await resumePulls().catch(() => undefined);
  return NextResponse.json(await replyFor(business));
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = typeof body.business === "string" ? await getBusiness(body.business) : null;
  if (!business) return NextResponse.json({ error: "not_found", message: "That business isn't there any more." }, { status: 404 });

  const { runs } = await pullsOf(business.id);
  const sets = mergeRuns(runs, business.cid);
  const candidates = await candidatesOf(business, sets);
  const targets = orderOf(body, business, sets, candidates);
  if (typeof targets === "string") return NextResponse.json({ error: "order", message: targets }, { status: 400 });
  const queue: Queue = body.queue === "priority" ? "priority" : "standard";

  // Reviews of a business still being bought: a second order would pay for the same ones again.
  const busy = runs.filter((r) => r.status === "running").flatMap((r) => r.data.targets).filter((t) => t.status === "posting" || t.status === "posted");
  const clash = targets.find((t) => busy.some((b) => b.cid === t.cid));
  if (clash) return NextResponse.json({ error: "running", message: `${clash.own ? "Your reviews are" : `${clash.name}'s reviews are`} still being collected. Wait for that pull to finish.` }, { status: 409 });

  const quote = quoteOf(quoteLines(targets, queue), PRICES_CHECKED);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  // Pulls the app stopped in the middle of claim their businesses here, before the order does.
  await resumePulls().catch(() => undefined);
  const order = { business: business.id, queue, targets: targets.map((t) => [t.cid, t.depth, t.mode]) };
  // An identical order already starting is joined. Otherwise the check that none of these reviews is being bought
  // and the start are one step (beginPull runs before this function's first await), so two different orders at
  // once can't both buy them.
  const { promise, joined } = once(`local-reviews:${identityOf(order)}`, async () => {
    const begun = beginPull({ businessId: business.id, label: labelOf(targets), queue, locationName: business.locationName ?? "United States", languageCode: "en", targets });
    return "clash" in begun ? { clash: begun.clash, run: null } : { clash: null, run: await begun.started };
  });
  try {
    const { clash: taken, run } = await promise;
    if (taken) return NextResponse.json({ error: "running", message: `${taken.own ? "Your reviews are" : `${taken.name}'s reviews are`} being bought by another pull. Nothing was sent; wait for it to finish.` }, { status: 409 });
    if (!run) return NextResponse.json({ error: "db", message: "Couldn't save the pull: the database isn't ready. Nothing was sent." }, { status: 503 });
    const active: ActivePull = {
      id: run.id,
      label: run.label,
      status: run.status,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      cost: run.cost,
      note: run.note,
      targets: (run.data as PullData).targets.map((t) => ({ cid: t.cid, name: t.name, own: t.own, depth: t.depth, status: t.status, note: t.note })),
    };
    return NextResponse.json({ run: active, joined });
  } catch (err) {
    return NextResponse.json({ error: "dataforseo", message: `The pull failed: ${(err as Error).message.slice(0, 200)}. It may have been charged; check the list before trying again.` }, { status: 502 });
  }
}
