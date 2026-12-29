import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { bad, contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { syncFindings } from "@/lib/geo/visibility/findings";
import { mentionHeadline } from "@/lib/geo/mentions/headline";
import { syncLocal } from "@/lib/geo/mentions/local";
import { MentionRefused, getEveryMention } from "@/lib/geo/mentions/service";
import { mentionDetail, runSummary } from "@/lib/geo/mentions/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const refusal = (err: MentionRefused) =>
  NextResponse.json({ error: err.code, message: err.message, ...err.detail }, { status: err.code === "bad_rows" || err.code === "no_target" || err.code === "nothing_to_run" ? 400 : err.code === "upstream_failed" ? 502 : err.code === "balance_short" ? 402 : 409 });

/**
 * GET /api/geo/ai-visibility/mentions?property=…&target=… → free, only reads:
 *   (default)            the last "Get every mention" run, its brands and months, whether DataForSEO is set up
 *   view=headline        what the Overview shows on top: the newest saved report's numbers, what was
 *                        fetched, and what the keyword checks found on top of them
 *   view=detail&fkey=&fam=   every stored row of one question on one platform family
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: p.get("property"), target: p.get("target") }, { change: false });
    if (!ctx.target) return NextResponse.json({ target: "", last: null, extras: { brands: null, history: [] }, dfs: false, rows: [] });
    const scope = ctx.scope;
    // As the keyword set files it: a subdomain of your own site is your site.
    const target = ctx.own ? ctx.ownTarget : ctx.target;
    const view = p.get("view");
    if (view === "detail") {
      const fkey = String(p.get("fkey") ?? "").trim();
      if (!fkey) return bad("no_question", "Which question?");
      const rows = await mentionDetail(scope, target, fkey, String(p.get("fam") ?? ""));
      return NextResponse.json({ target, rows });
    }
    if (view === "headline") {
      const set = await contextSet(ctx);
      if (set) await syncFindings(set.id).catch(() => null);
      const { catchingUp } = await syncLocal(scope, target, ctx.own);
      return NextResponse.json({ target, catchingUp, ...(await mentionHeadline(scope, target)) });
    }
    const [{ last, extras }, dfs] = await Promise.all([runSummary(scope, target), hasDataForSeoCredentials().catch(() => false)]);
    return NextResponse.json({ target, last, extras, dfs });
  } catch (err) {
    return failure(err);
  }
}

/**
 * POST /api/geo/ai-visibility/mentions { property, target, brand, rows, platforms, locationName, languageCode, brands, history, approved }
 * → the run, with the real cost DataForSEO returned. Spends: `approved` is the total on the card the
 * user accepted, and a card that no longer matches the plan is refused (409) before anything is sent.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json", "Bad request.");
  }
  try {
    const ctx = await trackContext({ property: body.property, target: body.target }, { change: true });
    const run = await getEveryMention({
      scope: ctx.scope,
      target: ctx.own ? ctx.ownTarget : ctx.target,
      own: ctx.own,
      brand: body.brand,
      rows: body.rows,
      platforms: body.platforms,
      locationName: body.locationName,
      languageCode: body.languageCode,
      brands: body.brands,
      history: body.history,
      approved: body.approved,
    });
    return NextResponse.json({ run });
  } catch (err) {
    if (err instanceof MentionRefused) return refusal(err);
    return failure(err);
  }
}
