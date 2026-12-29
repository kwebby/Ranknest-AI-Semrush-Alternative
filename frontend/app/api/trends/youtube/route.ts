import { NextResponse, type NextRequest } from "next/server";
import { countryFor } from "@/lib/trends/countries";
import { fetchMostPopular, searchVideos } from "@/lib/trends/youtube";
import { activeScope } from "@/lib/brain/active";
import { recordSearch } from "@/lib/brain/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/trends/youtube — with ?q= it searches, without it returns the region's
 * mostPopular chart. Both paginate through ?pageToken.
 *
 * Supported filters: ?country ?category ?order ?duration ?publishedAfter (search only —
 * the chart accepts a category and nothing else).
 *
 * A missing GOOGLE_API_KEY comes back as 200 + note, since YouTube is an optional source.
 *
 * A search (not a later page of it, not the chart) is remembered in the selected property's
 * Brain as "trends:youtube".
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim();
  const country = countryFor(params.get("country"));
  const pageToken = params.get("pageToken") ?? undefined;
  const categoryId = params.get("category") ?? undefined;
  if (q && !pageToken) recordSearch(q, { scope: await activeScope(), source: "trends:youtube" });

  try {
    const result = q
      ? await searchVideos({
          q,
          regionCode: country.iso,
          order: params.get("order") ?? undefined,
          duration: params.get("duration") ?? undefined,
          categoryId,
          publishedAfter: params.get("publishedAfter") ?? undefined,
          pageToken,
        })
      : await fetchMostPopular({ regionCode: country.iso, categoryId, pageToken });
    return NextResponse.json(result);
  } catch (err) {
    const message = (err as Error).message || "failed";
    if (message.startsWith("youtube_not_configured")) {
      return NextResponse.json({
        items: [],
        nextPageToken: null,
        note: "Add a GOOGLE_API_KEY (YouTube Data API v3) in .env.local to enable YouTube.",
      });
    }
    return NextResponse.json({ items: [], nextPageToken: null, error: message.slice(0, 200) }, { status: 502 });
  }
}
