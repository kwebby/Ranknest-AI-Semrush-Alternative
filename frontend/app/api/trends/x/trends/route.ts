import { NextResponse, type NextRequest } from "next/server";
import { countryFor } from "@/lib/trends/countries";
import { xDataState, XOutOfCreditError, XReadError } from "@/lib/x/data-provider";
import { hashOf, sharedAnswer, sharedCheck } from "@/lib/x/paid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/trends/x/trends?country=<display name> → X's trending topics for that country, and what
 * asking cost (`usd`). One answer is kept for 15 minutes for everyone who asks, and costs nothing again.
 *
 * X only publishes trends for the ~25 countries that carry a WOEID in lib/trends/countries;
 * for the rest we return an empty list with a note rather than an error, and the UI falls
 * back to keyword search. Live X data being off is likewise a note, not a failure.
 */
const KEEP_MS = 15 * 60_000;
/** As many as the page has room for. */
const SHOWN = 16;

export async function GET(req: NextRequest) {
  const { provider, why } = await xDataState();
  if (!provider) return NextResponse.json({ trends: [], note: why });

  const country = countryFor(req.nextUrl.searchParams.get("country"));
  if (!country.woeid) {
    return NextResponse.json({
      trends: [],
      note: "X trends aren't available for this country — search a keyword instead.",
    });
  }

  const { woeid } = country;
  const key = `x trends ${hashOf([provider.id, woeid])}`;
  const kept = !!sharedAnswer(key, KEEP_MS);
  try {
    const { trends, usd } = await sharedCheck(key, KEEP_MS, () => provider.getTrends(woeid, SHOWN));
    return NextResponse.json({ trends, usd: kept ? 0 : usd });
  } catch (err) {
    const message = (err as Error).message || "failed";
    const status = err instanceof XOutOfCreditError ? 402 : err instanceof XReadError ? (err.code === "wait" ? 429 : 400) : 502;
    return NextResponse.json({ trends: [], error: message.slice(0, 300) }, { status });
  }
}
