import { type NextRequest, NextResponse } from "next/server";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { isConnected } from "@/lib/gsc/service";
import { contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { mentionSummary, syncFindings } from "@/lib/geo/visibility/findings";
import { getAivisJob, remainingPrice } from "@/lib/geo/visibility/runner";
import { setViewRun } from "@/lib/geo/visibility/setview";
import { listRuns, listSets, lookUp, runCounts } from "@/lib/geo/visibility/store";
import { checkedWithoutResult, resultsPerRun } from "@/lib/geo/visibility/setview";
import { built, trendFor } from "@/lib/geo/visibility/views";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/geo/ai-visibility/track?property=…&target=… → the AI Visibility tracking overview for the
 * header property (or a competitor `target` inside its Brain): the keyword set, the newest run and
 * its summary (live while it runs), the runs list and the trend. Free: reads only.
 */
export async function GET(req: NextRequest) {
  try {
    const params = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: params.get("property"), target: params.get("target") }, { change: false });
    const [gsc, dfs] = await Promise.all([isConnected().catch(() => false), hasDataForSeoCredentials().catch(() => false)]);
    const set = await contextSet(ctx);
    const sets = (await lookUp(() => listSets(ctx.scope))).map((s) => ({ id: s.id, target: s.target, own: s.own, count: s.count, updatedAt: s.updatedAt }));
    if (!set) return NextResponse.json({ ...ctx, gsc, dfs, set: null, sets, runs: [], latest: null, summary: null, trend: [] });
    // What came back since the last read: keywords marked checked, mentions found (free, idempotent). The
    // first read after an update brings earlier checks in the background ("catchingUp": the page says so).
    const { catchingUp } = await syncFindings(set.id).catch(() => ({ catchingUp: false }));
    const runs = await listRuns(set.id, 200);
    const latest = runs[0] ?? null;
    const job = latest ? getAivisJob(latest.id) : null;
    // The report: the whole set (the latest result of every keyword × platform across its runs) unless
    // `run` picks one run of this set. The newest run's live progress is `latest`, either way.
    const picked = params.get("run") ? (runs.find((r) => r.id === params.get("run")) ?? null) : null;
    const results = await resultsPerRun(runs.slice(0, 60).map((r) => r.id));
    const view = picked ?? (latest ? setViewRun(set, runs) : null);
    const b = view && view.done > 0 ? await built(view) : null;
    const summary = b && (picked || (b.coverage?.keywords ?? 0) > 0) ? b.summary : null;
    return NextResponse.json({
      ...ctx,
      gsc,
      dfs,
      set,
      sets,
      // `results`: answers this run still holds (0 = every one replaced by a later check, or pruned).
      runs: runs.slice(0, 60).map(({ summary: s, ...r }) => ({ ...r, cited: s?.overall.cited ?? null, share: s?.overall.share ?? null, results: results.get(r.id) ?? 0 })),
      catchingUp,
      // What the report shows: "set" (with what it covers) or one run.
      view: picked
        ? { mode: "run", runId: picked.id }
        : { mode: "set", coverage: b?.coverage ?? null, platforms: view?.platforms ?? [], noResult: await checkedWithoutResult(set.id).catch(() => 0) },
      latest: latest
        ? { ...latest, summary: undefined, phase: job?.phase ?? null, counts: await runCounts(latest.id), ...(latest.status === "paused" ? { remaining: await remainingPrice(latest.id) } : {}) }
        : null,
      summary,
      trend: await trendFor(set.id),
      // "N new mentions found by your checks" (new = the saved AI mentions database report lacks them).
      mentions: await mentionSummary(set.scope, set.target).catch(() => null),
    });
  } catch (err) {
    return failure(err);
  }
}
