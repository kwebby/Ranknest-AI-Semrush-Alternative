import { type NextRequest, NextResponse } from "next/server";
import { listFanoutAnswers } from "@/lib/geo/fanout/store";
import { failure, fanoutContext } from "@/lib/geo/fanout/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/geo/query-fan-out/answers?property=…&keyword=… → the stored on-demand answers (one keyword's, or all), newest first. Free. */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    const keyword = (p.get("keyword") ?? "").trim().slice(0, 300);
    return NextResponse.json({ answers: await listFanoutAnswers(ctx.scope, keyword || undefined) });
  } catch (err) {
    return failure(err);
  }
}
