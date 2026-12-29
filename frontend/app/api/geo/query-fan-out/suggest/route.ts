import { type NextRequest, NextResponse } from "next/server";
import { failure, fanoutContext } from "@/lib/geo/fanout/http";
import { suggestKeywords } from "@/lib/geo/fanout/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/geo/query-fan-out/suggest?property=…&q= → saved keywords that contain what was typed. Free. */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const ctx = await fanoutContext(p.get("property"), { change: false });
    return NextResponse.json({ suggestions: await suggestKeywords(ctx.scope, p.get("q") ?? "") });
  } catch (err) {
    return failure(err);
  }
}
