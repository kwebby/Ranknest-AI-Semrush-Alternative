import { type NextRequest, NextResponse } from "next/server";
import { discoverThumbnails } from "@/lib/thumbs/discover";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/thumbs/discover?q=…&country=…  → top-performing videos for a keyword.
 *
 * Billed per call (DataForSEO), so the popup only calls it when the user presses Search —
 * never on open — and has said yes to its price question (`approved=1`). Without that, nothing is
 * searched or paid for.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim();
  if (!q) return NextResponse.json({ candidates: [], note: "Enter a topic to search." });
  if (params.get("approved") !== "1") {
    return NextResponse.json(
      { candidates: [], error: "not_approved", message: "Nothing was searched or paid for, because the price for this search wasn't approved." },
      { status: 409 },
    );
  }

  try {
    const candidates = await discoverThumbnails({
      keyword: q,
      locationName: params.get("country") || undefined,
      limit: Number(params.get("limit")) || 24,
    });
    return NextResponse.json({
      candidates,
      note: candidates.length ? undefined : "No videos found for that topic.",
    });
  } catch (err) {
    const message = (err as Error).message || "failed";
    return NextResponse.json({ candidates: [], error: message.slice(0, 200) }, { status: 502 });
  }
}
