import { type NextRequest, NextResponse } from "next/server";
import { bad, contextSet, contextSetForAction, failure, trackContext } from "@/lib/geo/visibility/http";
import { answersFor, batchProgress, isDone, needsCheck } from "@/lib/geo/visibility/batch";
import { syncFindings } from "@/lib/geo/visibility/findings";
import { applyFilter, byTop, facetCounts } from "@/lib/geo/visibility/keywords";
import { QUEUED, isQueued } from "@/lib/geo/visibility/platforms";
import { pageOf } from "@/lib/geo/visibility/report";
import {
  LABS_COUNT_COST,
  addDiscovered,
  addPasted,
  countLabsKeywords,
  filterOf,
  marketOf,
  platformsOf,
  refreshFromSearchConsole,
  removeCompetitorSet,
  setBrandTerms,
} from "@/lib/geo/visibility/service";
import { deleteKeywords, getSetById, loadKeywords } from "@/lib/geo/visibility/store";
import { SOURCE_LABEL, type VisKeyword } from "@/lib/geo/visibility/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SORTS: Record<string, (a: VisKeyword, b: VisKeyword) => number> = {
  keyword: (a, b) => a.keyword.localeCompare(b.keyword),
  impressions: (a, b) => (a.impressions ?? -1) - (b.impressions ?? -1),
  clicks: (a, b) => (a.clicks ?? -1) - (b.clicks ?? -1),
  position: (a, b) => (a.position ?? 9999) - (b.position ?? 9999),
  volume: (a, b) => (a.volume ?? -1) - (b.volume ?? -1),
  checked: (a, b) => (a.checkedAt ?? "").localeCompare(b.checkedAt ?? ""),
  source: (a, b) => a.sources.map((x) => SOURCE_LABEL[x]).join(", ").localeCompare(b.sources.map((x) => SOURCE_LABEL[x]).join(", ")),
};

/**
 * GET /api/geo/ai-visibility/track/keywords?property=…&target=…&page=&size=&sort=&dir=&filter=<json>
 *     &platforms=ai_mode,chatgpt&language=en&done=unchecked|checked
 * → one page of the set's keywords after the filters, with the facet counts the filter panel shows and
 * "N checked · N to go" for the platforms picked (the same rule the run's next batch uses: ./batch).
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await trackContext({ property: p.get("property"), target: p.get("target") }, { change: false });
    const set = await contextSet(ctx);
    if (!set) return NextResponse.json({ set: null, rows: [], total: 0, page: 1, pages: 1, facets: null });
    let filter = {};
    try {
      filter = filterOf(JSON.parse(p.get("filter") || "{}"));
    } catch {
      filter = {};
    }
    // Results that came back since the last read are marked checked first (free, idempotent); a long
    // first back-fill carries on in the background and the page says so.
    const { catchingUp } = await syncFindings(set.id).catch(() => ({ catchingUp: false }));
    const all = await loadKeywords(set.id);
    const platforms = platformsOf(String(p.get("platforms") ?? "").split(",").filter(Boolean));
    const answers = await answersFor(platforms, marketOf({ languageCode: p.get("language") }).languageCode, (pl) => (isQueued(pl) ? QUEUED[pl].languages() : Promise.resolve(null)));
    const matching = applyFilter(all, filter);
    const progress = batchProgress(matching, platforms, answers);
    const done = p.get("done");
    const kept = done === "unchecked" ? matching.filter((k) => needsCheck(k, platforms, answers)) : done === "checked" ? matching.filter((k) => isDone(k, platforms, answers)) : matching;
    // A whitelist read with Object.hasOwn: "__proto__" or "constructor" is not a column.
    const sortKey = p.get("sort") ?? "";
    const sort = Object.hasOwn(SORTS, sortKey) ? SORTS[sortKey] : undefined;
    const dir = p.get("dir") === "asc" ? 1 : -1;
    const sorted = sort ? [...kept].sort((a, b) => dir * sort(a, b) || a.keyword.localeCompare(b.keyword)) : [...kept].sort(byTop);
    const size = Math.min(500, Math.max(10, Number(p.get("size")) || 100));
    const paged = pageOf(sorted, Number(p.get("page")) || 1, size);
    // `done`: checked on every picked platform that answers it — the rows the next batch skips.
    const rows = paged.rows.map((k) => ({ ...k, done: isDone(k, platforms, answers) }));
    return NextResponse.json({ set, ...paged, rows, filtered: kept.length, facets: facetCounts(all), progress, catchingUp });
  } catch (err) {
    return failure(err);
  }
}

type Body = {
  property?: unknown;
  target?: unknown;
  action?: unknown;
  text?: unknown;
  keys?: unknown;
  terms?: unknown;
  locationName?: unknown;
  languageCode?: unknown;
  /** Paid actions: the price the user approved on the page's confirm dialog. */
  approvedCost?: unknown;
};

/**
 * POST /api/geo/ai-visibility/track/keywords → change the set:
 *   gsc       every Search Console query for the property (free)
 *   paste     a pasted list (`text`)
 *   discover  the questions the old AI Visibility report found (free, from its saved report)
 *   labs_count  how many keywords DataForSEO Labs has for the target — ONE paid call, approved first
 *   remove    drop `keys`
 *   brand     the extra brand terms (`terms`), re-tagging branded keywords
 *   delete_set  remove a COMPETITOR's set and everything checked for it (asked first on the page)
 */
export async function POST(req: NextRequest) {
  let body: Body = {};
  try {
    body = (await req.json()) as Body;
  } catch {
    return bad("invalid_json", "The request body is not JSON.");
  }
  try {
    const ctx = await trackContext(body, { change: true });
    // Every action here is the user's own (load, paste, count, remove): the set is made on the first.
    const set = body.action === "delete_set" ? await contextSet(ctx) : await contextSetForAction(ctx);
    if (!set) return bad("no_target", "Pick a property in the header, or type a competitor's domain.");
    switch (body.action) {
      case "gsc": {
        if (!ctx.own || !ctx.property) return bad("not_own", "Search Console keywords are only for the property selected in the header.");
        const out = await refreshFromSearchConsole(set, ctx.property);
        return NextResponse.json({ ok: true, ...out, set: await getSetById(set.id) });
      }
      case "paste": {
        const out = await addPasted(set, String(body.text ?? "").slice(0, 400_000));
        return NextResponse.json({ ok: true, ...out, set: await getSetById(set.id) });
      }
      case "discover": {
        const out = await addDiscovered(set);
        return NextResponse.json({ ok: true, ...out, set: await getSetById(set.id) });
      }
      case "labs_count": {
        // Always ask first: the page shows the price; a request without it spends nothing.
        if (Number(body.approvedCost) !== LABS_COUNT_COST) return bad("not_approved", `Counting the target's keywords costs ${LABS_COUNT_COST}; approve it first.`, 409, { cost: LABS_COUNT_COST });
        const out = await countLabsKeywords(set, marketOf(body));
        return NextResponse.json({ ok: true, ...out, set: await getSetById(set.id) });
      }
      case "remove": {
        const keys = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 60_000) : [];
        const removed = await deleteKeywords(set.id, keys);
        return NextResponse.json({ ok: true, removed, set: await getSetById(set.id) });
      }
      case "brand": {
        await setBrandTerms(set, Array.isArray(body.terms) ? body.terms.map(String) : []);
        return NextResponse.json({ ok: true, set: await getSetById(set.id) });
      }
      case "delete_set": {
        // Asked first on the page (it names what goes); the site's own set is never removed here.
        const out = await removeCompetitorSet(set);
        return NextResponse.json({ ok: true, ...out });
      }
      default:
        return bad("unknown_action", "Unknown action.");
    }
  } catch (err) {
    return failure(err);
  }
}
