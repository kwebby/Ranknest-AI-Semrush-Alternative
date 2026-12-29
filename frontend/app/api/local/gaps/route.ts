/**
 * Keyword gaps for one business.
 *
 * GET ?business=<id>[&run=<runId>]: free. The competitors to choose from (the best on this business's
 * latest map scans, the watched ones), the map-pack gaps those scans show, the earlier checks, one check
 * with its data (the asked one, else the newest), and the newest finished checks for the timeline.
 * `site` (lib/local/kb gapPages): for that check's keywords, the website's best page about each one, by
 * gapKey(keyword), from its Knowledge Base, with `kb: null` and a `note` when there's none to read.
 *
 * POST { business, competitors: string[], approved? }: the paid check. Without `approved` it answers
 * { quote } and sends nothing. Then: approval, balance, one run per identical order, the run written
 * before anything is sent. It answers { runId } at once; the page follows GET /api/local/runs/<runId>.
 * While another gap check of this business is running it answers 409 and buys nothing.
 */
import { NextResponse } from "next/server";
import { competitorOptions, mapPackGaps } from "@/lib/local/gaps/known";
import { cleanCompetitors, gapQuote, startGaps } from "@/lib/local/gaps/runner";
import { countryOf, knownFor } from "@/lib/local/gaps/sources";
import { trimmed, type GapSnapshot } from "@/lib/local/gaps/history";
import { opportunities, type GapRunData } from "@/lib/local/gaps/types";
import { gapPages } from "@/lib/local/kb";
import { bodyOf, checkApproval, checkBalance, settleStale } from "@/lib/local/paid";
import { getBusiness, getRun, listRuns } from "@/lib/local/store";
import type { LocalRun, LocalRunSummary } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How many finished checks the timeline steps through. */
const TIMELINE_CHECKS = 8;

/** The check to show: the newest running one, else the newest finished, else the newest. */
function pick(runs: LocalRunSummary[]): LocalRunSummary | undefined {
  return runs.find((r) => r.status === "running") ?? runs.find((r) => r.status === "done") ?? runs[0];
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const business = await getBusiness(params.get("business") ?? "");
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await settleStale("gaps");
  const runs = await listRuns(business.id);
  const known = await knownFor(business, runs);
  const checks = runs.filter((r) => r.kind === "gaps");
  const asked = params.get("run");
  const chosen = asked ? checks.find((r) => r.id === asked) : pick(checks);
  const run = chosen ? await getRun<GapRunData>(chosen.id) : null;
  // Every finished check (the newest few), oldest first, for the timeline: Play steps through them.
  const snapshots: GapSnapshot[] = [];
  for (const r of checks.filter((c) => c.status === "done").slice(0, TIMELINE_CHECKS).reverse()) {
    const full = r.id === run?.id ? run : await getRun<GapRunData>(r.id);
    if (full && Array.isArray(full.data?.competitors)) snapshots.push({ id: full.id, at: full.createdAt, cost: full.cost, data: trimmed(full.data) });
  }
  // Which keywords the business's own website already has a page about (its Knowledge Base: free, on this computer).
  const site = run && Array.isArray(run.data?.competitors) && run.data.parts ? await gapPages(business, opportunities(run.data, business).rows.map((r) => r.keyword)).catch(() => null) : null;
  return NextResponse.json({
    site,
    checks: snapshots,
    candidates: competitorOptions({ grids: known.grids, ownCid: business.cid, ownDomain: business.domain, watched: business.watched, places: known.places }),
    mapPack: mapPackGaps(known.grids, business.cid),
    // Each scanned keyword with this business's share of points in the top 3 (SoLV).
    scans: known.grids.map((g) => ({ keyword: g.keyword, at: g.at, points: g.points.length, top3: g.points.filter((p) => { const i = p.indexOf(business.cid); return i >= 0 && i < 3; }).length })),
    runs: checks,
    run: run as LocalRun<GapRunData> | null,
    location: countryOf(business.locationName),
  });
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const business = await getBusiness(typeof body.business === "string" ? body.business : "");
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const you = business.domain;
  if (!you) return NextResponse.json({ error: "no_domain", message: "Add this business's website first: the check compares websites." }, { status: 400 });
  const domains = cleanCompetitors(body.competitors, you);
  if (!domains.length) return NextResponse.json({ error: "competitors", message: "Pick at least one competitor's website." }, { status: 400 });

  const quote = gapQuote(you, domains);
  if (body.approved === undefined) return NextResponse.json({ quote });
  const refused = (await checkApproval(quote, body.approved)) ?? (await checkBalance(quote.price));
  if (refused) return refused;

  // Keep the name and where each one came from, for the table's headings.
  const known = await knownFor(business);
  const options = competitorOptions({ grids: known.grids, ownCid: business.cid, ownDomain: you, watched: business.watched, places: known.places, typed: domains });
  const competitors = domains.map((d) => {
    const o = options.find((x) => x.domain === d);
    return { domain: d, name: o?.name ?? null, cid: o?.cid ?? null, from: o?.from ?? ("typed" as const) };
  });
  // A check cut off by a restart isn't running any more (Labs is Live): settle it, so only a real one refuses.
  await settleStale("gaps").catch(() => undefined);
  const { runId, joined, busy } = await startGaps({ business, you, competitors, locationName: countryOf(business.locationName), languageCode: "en" });
  if (busy) return NextResponse.json({ error: "running", runId: busy, message: "A keyword gap check for this business is still running. Wait for it to finish, then check again. Nothing was bought." }, { status: 409 });
  if (!runId) return NextResponse.json({ error: "db", message: "Couldn't start it: the database isn't ready. Nothing was bought." }, { status: 503 });
  return NextResponse.json({ runId, joined, cost: null, quote });
}
