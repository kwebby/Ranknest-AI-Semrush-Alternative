import { type NextRequest, NextResponse } from "next/server";
import { contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { groundingData } from "@/lib/geo/grounding/server";
import {
  ReportError,
  cancelCompareJob,
  comparePlan,
  comparedKeywords,
  getCompareJob,
  latestComparison,
  readInputFrom,
  reportAsk,
  startCompare,
} from "@/lib/geo/grounding/analysis";
import { cardToken } from "@/lib/geo/fanout/paid";
import { answerPaid, approvedOf, cardOf, ownerOf } from "@/lib/geo/fanout/paidHttp";
import { buyReport, discardHeldReport, finishAsk, heldReports, saveHeldReport } from "@/lib/geo/fanout/report";
import { sidecarAvailable } from "@/lib/kb/fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Keywords offered in the picker: the ones with an answer to ground, most impressions first. */
const PICKER_MAX = 3000;

const bad = (error: string, message: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error, message, ...extra }, { status });

/**
 * GET  /api/geo/query-fan-out/grounding/compare?property=…                 the keywords to pick from
 * GET  …?property=…&keyword=…                                             the pages to read, ours, the last comparison, the AI ask
 * GET  …?property=…&held=1                                                paid reports that are running, or waiting to be saved
 * GET  …?job=<id>                                                         a reading's progress
 * POST { action: "read", keyword, urls, ours }                            start reading (free)
 * POST { action: "cancel", job }                                          stop reading
 * POST { action: "save", work }                                           save a paid report again (free)
 * POST { action: "discard", work, confirmed: true }                       discard a paid report for good (free)
 * POST { action: "report", id, approved: true, card }                     the ONE AI call, after the user approved it
 * POST { action: "finish", id, approved: true, card }                     one AI call for only the parts a cut-off report is
 *                                                                         missing, after the user approved it
 *
 * Always the header property's own site. Reading pages is free (the crawl4ai sidecar, else a
 * direct read; public addresses only). Only "report" and "finish" spend, only with `approved`, and
 * never twice for the same report (lib/geo/fanout/report). Both also send what their price question
 * showed (approvedTokens, approvedModel), and anything dearer is refused. Everything free comes first.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: p.get("property"), target: null }, { change: false });
    const owner = ownerOf(ctx);
    const jobId = p.get("job");
    if (jobId) {
      const job = getCompareJob(ctx.scope, jobId);
      return job ? NextResponse.json({ job }) : bad("unknown_job", "That reading is no longer running. Start it again.", 404);
    }
    if (p.get("held") === "1") return NextResponse.json({ property: ctx.property, kept: owner ? heldReports(owner) : [] });
    const set = ctx.target ? await contextSet(ctx) : null;
    const keyword = (p.get("keyword") ?? "").trim().slice(0, 300);
    const kbProperty = ctx.property ?? (p.get("property") || null);
    if (!keyword) {
      const [data, compared] = await Promise.all([groundingData({ scope: ctx.scope, target: ctx.target, set }), comparedKeywords(ctx.scope).catch(() => [])]);
      const seen = new Set<string>();
      const keywords: { keyword: string; impressions: number | null; compared: boolean }[] = [];
      for (const k of compared) {
        if (seen.has(k.toLowerCase())) continue;
        seen.add(k.toLowerCase());
        keywords.push({ keyword: k, impressions: null, compared: true });
      }
      for (const r of [...data.rows].sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1))) {
        if (seen.has(r.keyword.toLowerCase()) || keywords.length >= PICKER_MAX) continue;
        seen.add(r.keyword.toLowerCase());
        keywords.push({ keyword: r.keyword, impressions: r.impressions, compared: false });
      }
      return NextResponse.json({ property: ctx.property, target: ctx.target, keywords, kept: owner ? heldReports(owner) : [] });
    }
    const [plan, last, sidecar] = await Promise.all([
      comparePlan({ scope: ctx.scope, target: ctx.target, property: kbProperty, set, keyword }),
      latestComparison(ctx.scope, keyword).catch(() => null),
      sidecarAvailable().catch(() => false),
    ]);
    return NextResponse.json({ property: ctx.property, target: ctx.target, plan, last, sidecar, ask: await reportAsk(last, ctx.target), finish: finishAsk(last, ctx.target), kept: owner ? heldReports(owner) : [], card: cardToken() });
  } catch (err) {
    return answerPaid(err, failure);
  }
}

export async function POST(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const ctx = await trackContext({ property: p.get("property") ?? body.property, target: null }, { change: true });
    if (!ctx.target) return bad("no_property", "Pick your site with the property picker at the top first.");
    const action = String(body.action ?? "");

    if (action === "cancel") {
      const job = cancelCompareJob(ctx.scope, String(body.job ?? ""));
      return job ? NextResponse.json({ job }) : bad("unknown_job", "That reading is no longer running.", 404);
    }

    if (action === "read") {
      const keyword = String(body.keyword ?? "").trim().slice(0, 300);
      if (!keyword) return bad("no_keyword", "Pick a keyword first.");
      const set = await contextSet(ctx);
      const kbProperty = ctx.property ?? ((p.get("property") ?? (typeof body.property === "string" ? body.property : "")) || null);
      const plan = await comparePlan({ scope: ctx.scope, target: ctx.target, property: kbProperty, set, keyword });
      if (!plan.cited.length) return bad("no_cited", "No AI answer cited a page for this keyword yet. Run AI Visibility on it first.", 409);
      const input = readInputFrom(plan, body, ctx.scope);
      if ("error" in input) return bad("bad_pages", input.error);
      return NextResponse.json({ job: startCompare(input) });
    }

    const owner = ownerOf(ctx);
    if (!owner) return bad("no_property", "Pick your site with the property picker at the top first.");
    if (action === "save") return NextResponse.json({ comparison: await saveHeldReport(owner, String(body.work ?? "")), kept: heldReports(owner) });
    if (action === "discard") {
      const work = String(body.work ?? "");
      if (body.confirmed !== true) return bad("not_confirmed", "Nothing was discarded. Discarding this paid report can't be undone.", 409, { lose: heldReports(owner).find((r) => r.id === work) ?? null });
      await discardHeldReport(owner, work);
      return NextResponse.json({ kept: heldReports(owner) });
    }

    if (action === "report" || action === "finish") {
      // The only paid steps: never without the user's approval of the ask card.
      if (body.approved !== true) return bad("not_approved", "The report uses your AI model: approve it first.", 409);
      const bought = await buyReport(owner, { id: String(body.id ?? ""), finish: action === "finish", card: cardOf(body.card), approved: approvedOf(body) });
      return NextResponse.json(bought);
    }

    return bad("unknown_action", "Unknown action.");
  } catch (err) {
    if (err instanceof ReportError) {
      const status = err.code === "not_found" ? 404 : err.code === "ai_failed" ? 502 : 409;
      return NextResponse.json({ error: err.code, message: err.message }, { status });
    }
    return answerPaid(err, failure);
  }
}
