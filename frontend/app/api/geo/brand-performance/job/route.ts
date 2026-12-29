import { type NextRequest, NextResponse } from "next/server";
import { NO_ROOM, brandPerfChoices, brandPerfKey, finishedRuns, joinableBrandPerfJob, noRoom, startBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { savedElsewhere } from "@/lib/geo/brandperf-saved";
import { freeReport, refusal, siteOf } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StartBody = {
  domain?: unknown;
  brand?: unknown;
  competitors?: unknown;
  locationName?: unknown;
  languageCode?: unknown;
  /** The property selected on the page: its Brain gets the report. "" for none. */
  property?: unknown;
  /** Analyze: open a saved report instead of paying for a new one. Re-run leaves it out. */
  unlessSaved?: unknown;
  /** The user has said yes to the question `ask` asks for. It covers this one request. */
  approved?: unknown;
};

/**
 * GET /api/geo/brand-performance/job?domain=…&brand=…&location=…&language=…&property=…
 * → { found, id?, savedAt?, report?, competitors?, unsaved? } — this property's last report of this brand
 * and market, and the competitors it was asked for (empty: it found its own; null: not known).
 *
 * Another property's report is never found, even for the same site and brand. `found: false` means
 * there really is none. If that can't be told, it's a 503 "saved_unavailable", and nothing should start.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const domain = String(params.get("domain") ?? "").trim();
  if (!domain) return NextResponse.json({ found: false });
  const { scope, refused } = await siteOf(params.get("property"));
  if (refused) return refused;

  try {
    const free = await freeReport(
      brandPerfChoices({
        domain,
        brand: params.get("brand") ?? undefined,
        locationName: params.get("location") ?? undefined,
        languageCode: params.get("language") ?? undefined,
      }),
      scope,
    );
    return NextResponse.json(free ? { found: true, ...free } : { found: false });
  } catch (err) {
    return refusal(err);
  }
}

/**
 * POST /api/geo/brand-performance/job → { jobId, joined, choices }, { found: true, …the report } or { ask }
 * The analysis runs for minutes, so it is started in the background; poll
 * GET /api/geo/brand-performance/status?id=<jobId>.
 *
 * SPENDING: this is the page's only request that can cost money. If the same analysis is already
 * running, or finished but isn't saved yet, it joins that one (`joined`) and nothing more is paid
 * (lib/geo/brandperf-jobs.ts). Analyze sends `unlessSaved`, so a report saved since the page looked for
 * one is opened instead of paid for. If it can't tell what's already been paid for, it refuses (503),
 * and nothing is started.
 *
 * Analyze used to open any property's report of the same site and brand. Now it only opens this
 * property's, so it could charge where it used to be free. `ask: "other_property"` means it would, and
 * nothing was started: ask the user first, then send the same request again with `approved`.
 *
 * A new analysis is only ever paid for after the price question. Without `approved`, nothing new starts:
 * it joins the same analysis if it's running or isn't saved yet, or answers `ask: "price"`. `approved`
 * covers this one request, for this property and these choices.
 */
export async function POST(req: NextRequest) {
  let body: StartBody = {};
  try {
    body = (await req.json()) as StartBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const domain = String(body.domain ?? "").trim();
  if (!domain) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const opts = {
    domain,
    brand: body.brand ? String(body.brand) : undefined,
    competitors: Array.isArray(body.competitors) ? body.competitors.map((c) => String(c)) : undefined,
    locationName: body.locationName ? String(body.locationName) : undefined,
    languageCode: body.languageCode ? String(body.languageCode) : undefined,
  };
  const choices = brandPerfChoices(opts);
  // The selected property's Brain, fixed now — the report is saved after this request ends.
  const { scope, refused } = await siteOf(body.property);
  if (refused) return refused;

  try {
    // A run can finish between the page's look for a saved report and this request, or during the looks
    // below. So look here too, and again whenever one that this would open has finished in the meantime.
    if (body.unlessSaved === true) {
      const subject = brandPerfKey(choices.domain, choices.brand, choices.locationName, choices.languageCode);
      let before = finishedRuns(subject, scope);
      while (!joinableBrandPerfJob(opts, scope)) {
        // If either look fails, it throws, and nothing starts: that never means there's no report.
        const free = await freeReport(choices, scope);
        if (free) return NextResponse.json({ found: true, ...free });
        const ask = body.approved !== true && (await savedElsewhere(subject, scope));
        const now = finishedRuns(subject, scope);
        if (now === before) {
          if (ask && !joinableBrandPerfJob(opts, scope)) return NextResponse.json({ ask: "other_property" });
          break;
        }
        before = now;
      }
    }

    // No `await` from here on, so nothing can start or finish in between.
    const joined = joinableBrandPerfJob(opts, scope);
    if (!joined && body.approved !== true) {
      // No room to keep another: say so now, rather than ask a price for something that can't start.
      if (noRoom()) throw new Error(NO_ROOM);
      return NextResponse.json({ ask: "price", choices });
    }
    const jobId = startBrandPerfJob(opts, { scope });
    return NextResponse.json({ jobId, joined: joined !== null, choices });
  } catch (err) {
    return refusal(err);
  }
}
