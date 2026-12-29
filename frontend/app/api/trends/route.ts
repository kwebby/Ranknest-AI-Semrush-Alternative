import { NextResponse, type NextRequest } from "next/server";
import { countryFor } from "@/lib/trends/countries";
import { fetchTrendingSearches } from "@/lib/trends/google-trends";
import { exploreKeyword } from "@/lib/trends/trends-explore";
import { searchGoogleNews } from "@/lib/trends/google-news";
import { fetchFeed } from "@/lib/trends/rss";
import { activeScope } from "@/lib/brain/active";
import { recordSearch } from "@/lib/brain/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The News panel's first page; a larger `depth` is its Load more, not a new search. */
const NEWS_FIRST_PAGE = 30;

/**
 * GET /api/trends — the Google-backed half of the Trends dashboard. One endpoint, three
 * sources selected by ?source= (X and YouTube have their own routes because they page).
 *
 *   ?source=trends            → today's trending searches for ?country=
 *   ?source=trends&q=…        → Explore that keyword instead: interest graph + top/rising
 *   ?source=news[&q=…]        → Google News; with no q it searches the #1 trending term
 *   ?source=rss&feed=<url>    → an ad-hoc feed the user pasted
 *
 * Every upstream failure comes back as 502 with a truncated message and an empty items
 * array, so the dashboard can show the error inline without special-casing shapes.
 *
 * A keyword the user explores or searches the news for is remembered in the selected
 * property's Brain (a settled search, "trends:trends" / "trends:news"). Not remembered: the
 * trending list itself, News with no keyword, Load more, and the "why is this popular" lookup
 * (`origin=why`), which searches a trending headline rather than anything the user typed.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const source = params.get("source") ?? "trends";
  const q = (params.get("q") ?? "").trim();
  const date = params.get("date") ?? undefined;
  const feed = params.get("feed") ?? "";
  const country = countryFor(params.get("country"));

  try {
    if (source === "trends") {
      if (q) {
        recordSearch(q, { scope: await activeScope(), source: "trends:trends" });
        const explored = await exploreKeyword({
          keyword: q,
          // DataForSEO treats an absent location as worldwide; the US is its default anyway
          locationName: country.name === "United States" ? undefined : country.name,
          timeRange: date === "today" ? "past_day" : "past_30_days",
        });
        const items = [...explored.rising, ...explored.top].filter((item) => item.title);
        return NextResponse.json({
          source,
          items,
          keyword: explored.keyword,
          graph: explored.graph,
          average: explored.average,
          note: items.length ? undefined : "No related rising queries — see the interest graph.",
        });
      }
      const items = await fetchTrendingSearches(country.iso);
      return NextResponse.json({ source, items });
    }

    if (source === "news") {
      let keyword = q;
      if (!keyword) {
        // no keyword: fall back to whatever is trending #1 right now
        const trending = await fetchTrendingSearches(country.iso).catch(() => []);
        keyword = trending[0]?.title ?? "";
      }
      if (!keyword) {
        return NextResponse.json({ source, items: [], note: "Enter a keyword to search Google News." });
      }
      const sort = params.get("sort") ?? undefined;
      const depth = Number(params.get("depth")) || undefined;
      if (q && (depth ?? 0) <= NEWS_FIRST_PAGE && params.get("origin") !== "why") {
        recordSearch(q, { scope: await activeScope(), source: "trends:news" });
      }
      const items = await searchGoogleNews({ keyword, locationName: country.name, date, sort, depth });
      return NextResponse.json({ source, items, keyword });
    }

    if (source === "rss") {
      if (!feed) return NextResponse.json({ source, items: [], note: "Paste an RSS or Atom feed URL." });
      const { title, items } = await fetchFeed(feed);
      return NextResponse.json({ source, items, feedTitle: title });
    }

    return NextResponse.json({ source, items: [], error: "unknown_source" }, { status: 400 });
  } catch (err) {
    const message = (err as Error).message || "failed";
    return NextResponse.json({ source, items: [], error: message.slice(0, 200) }, { status: 502 });
  }
}
