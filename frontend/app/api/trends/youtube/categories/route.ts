import { NextResponse, type NextRequest } from "next/server";
import { countryFor } from "@/lib/trends/countries";
import { fetchCategories } from "@/lib/trends/youtube";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/trends/youtube/categories?country=… → the category filter's options.
 *
 * Categories are region-specific. Any failure (no API key, quota, bad region) collapses
 * to an empty list: the filter simply doesn't render, which is better than blocking the
 * YouTube tab on a purely cosmetic call.
 */
export async function GET(req: NextRequest) {
  const country = countryFor(req.nextUrl.searchParams.get("country"));
  try {
    const categories = await fetchCategories(country.iso);
    return NextResponse.json({ categories });
  } catch {
    return NextResponse.json({ categories: [] });
  }
}
