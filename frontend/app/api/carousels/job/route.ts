import { type NextRequest, NextResponse } from "next/server";
import { startCarouselJob } from "@/lib/carousels/jobs";
import { NOT_APPROVED, approvesJob, jobApproval, jobPriceWords } from "@/lib/carousels/price";
import { listCarousels } from "@/lib/carousels/store";
import { namesProperty } from "@/lib/gsc/resolve";
import { siteOrNone } from "@/lib/gsc/requestSite";
import type { BrandConfig, CarouselRatio, CarouselSource, CreditConfig, GenQuality } from "@/lib/carousels/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CreateJobBody = {
  property?: unknown;
  title?: unknown;
  presetId?: unknown;
  ratio?: unknown;
  quality?: unknown;
  slideCount?: unknown;
  source?: CarouselSource;
  brand?: BrandConfig;
  credit?: CreditConfig;
  /** The yes to the price question: what it was asked for (lib/carousels/price). */
  approved?: unknown;
};

const RATIOS: CarouselRatio[] = ["1:1", "4:5", "9:16"];
const QUALITIES: GenQuality[] = ["low", "medium", "high"];

/**
 * GET /api/carousels/job?property=… → { carousels } — the saved-carousel list.
 * GET /api/carousels/job?price=1&kind=…&research=1 → { price } — what "Generate carousel" costs. Free.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (q.get("price")) {
    return NextResponse.json({ price: await jobPriceWords(jobApproval({ kind: q.get("kind"), research: q.get("research") === "1" })) }, { headers: { "Cache-Control": "no-store" } });
  }
  const property = req.nextUrl.searchParams.get("property");
  const carousels = await listCarousels(property ?? undefined).catch(() => []);
  return NextResponse.json({ carousels });
}

/**
 * POST /api/carousels/job → { jobId }
 * Starts script generation in the background; poll GET /api/carousels/status?id=<jobId>.
 * Everything the client sends is clamped here rather than trusted downstream.
 *
 * A carousel can have no property. One that's named has to be the account's (lib/gsc/requestSite),
 * and so does the one its brand comes from, which has to be the same one.
 */
export async function POST(req: NextRequest) {
  let body: CreateJobBody = {};
  try {
    body = (await req.json()) as CreateJobBody;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const source = (body.source ?? {}) as CarouselSource;
  if (!source.topic && !source.url && !source.fileUrl) {
    return NextResponse.json({ error: "empty_source" }, { status: 400 });
  }
  // The price question comes first: without a yes to it, for this source, nothing is started.
  if (!approvesJob(body.approved, source)) return NextResponse.json({ error: "not_approved", message: NOT_APPROVED }, { status: 409 });

  const ratio = RATIOS.includes(String(body.ratio) as CarouselRatio) ? (body.ratio as CarouselRatio) : "4:5";
  const quality = QUALITIES.includes(String(body.quality) as GenQuality) ? (body.quality as GenQuality) : "medium";
  const slideCount = Math.min(Math.max(Number(body.slideCount) || 6, 3), 12);
  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;
  const brand: BrandConfig = body.brand ?? { source: "none", colors: [] };
  if (namesProperty(brand.property) && brand.property !== property) {
    return NextResponse.json({ error: "site_mismatch", message: "The carousel and its brand are for different sites. Nothing was started." }, { status: 400 });
  }
  const credit: CreditConfig = body.credit ?? { handle: "", website: "", showOnAll: true };

  const jobId = startCarouselJob({
    property,
    title: String(body.title ?? "").trim(),
    presetId: String(body.presetId ?? ""),
    ratio,
    slideCount,
    quality,
    source,
    brand,
    credit,
  });
  return NextResponse.json({ jobId });
}
