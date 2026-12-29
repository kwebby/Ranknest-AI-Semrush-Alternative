/**
 * The fitted virality model's public surface.
 *
 * The calendar needs the posting-hour curve and the UI needs the corpus limitation string, but
 * neither should import the model bundle into a client component — it would ship the whole
 * table to the browser on every page. This exposes only what the UI renders.
 */

import { NextResponse } from "next/server";
import { X_MODEL } from "@/lib/x/score/model.data";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    modelVersion: X_MODEL.modelVersion,
    corpusN: X_MODEL.corpusN,
    corpusCreators: X_MODEL.corpusCreators,
    corpusDateRange: X_MODEL.corpusDateRange,
    limitation: X_MODEL.limitation,
    hourCurveUtc: X_MODEL.hourCurveUtc,
  });
}
