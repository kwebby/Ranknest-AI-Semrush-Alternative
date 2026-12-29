import { type NextRequest, NextResponse } from "next/server";
import { brandMeta } from "@/lib/brand/used";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { promptResearch } from "@/lib/geo/prompts";
import { activeScope } from "@/lib/brain/active";
import { saveOrKeep } from "../ai-responses/kept";
import { compactNumber } from "@/lib/gsc/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ResearchBody = {
  seed?: unknown;
  locationName?: unknown;
  languageCode?: unknown;
  property?: unknown;
};

/**
 * POST /api/geo/prompt-research → the full report.
 * Demo reports are deliberately NOT saved to history — they are the same canned data
 * for every seed and would clutter the list.
 *
 * `property` (optional) is whose Brand Voice goes to the model, and whose Brain the run is filed in. It
 * has to be the account's (lib/gsc/requestSite), which is checked before anything is spent. With none,
 * there's no brand, and the run is filed under the property selected in the app.
 *
 * A report is paid for. If it can't be saved, it's kept (../ai-responses/kept), and the report comes
 * back with `saveFailed: true` and `unsaved: { id, onDisk }`, so it can be saved again for free
 * (../ai-responses/unsaved). `unsaved: null`: it couldn't be kept either.
 */
export async function POST(req: NextRequest) {
  let body: ResearchBody = {};
  try {
    body = (await req.json()) as ResearchBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const seed = String(body.seed ?? "").trim();
  if (!seed) return NextResponse.json({ error: "empty_seed" }, { status: 400 });
  const locationName = body.locationName ? String(body.locationName) : "United States";
  const languageCode = body.languageCode ? String(body.languageCode) : "en";

  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;

  try {
    const report = await promptResearch({ seed, locationName, languageCode, brandSite: property });
    if (!report.demo) {
      const scope = property ?? (await activeScope().catch(() => ""));
      const saved = await saveOrKeep("promptresearch", scope, seed, {
        tool: "promptresearch",
        query: `${seed.trim().toLowerCase()}::${locationName.trim().toLowerCase()}::${languageCode.trim().toLowerCase()}`,
        location: locationName,
        language: languageCode,
        title: seed,
        subtitle: `${report.totals.prompts} prompts · ${report.totals.categories} categories · ${compactNumber(report.totals.totalAiVolume)} AI vol`,
        data: { research: report },
        scope,
        meta: brandMeta(property),
      });
      if ("unsaved" in saved) return NextResponse.json({ ...report, saveFailed: true, unsaved: saved.unsaved });
    }
    return NextResponse.json(report);
  } catch (err) {
    const message = (err as Error).message;
    const error = /not_configured/.test(message) ? "not_configured" : "fetch_failed";
    return NextResponse.json({ error, message }, { status: error === "not_configured" ? 409 : 502 });
  }
}
