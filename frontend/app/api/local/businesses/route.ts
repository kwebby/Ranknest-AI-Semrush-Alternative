/** GET ?property=… the property's businesses. POST { property, place, locationName?, keywords? } adds one (free: the place came from a search already paid for). */
import { NextResponse } from "next/server";
import { placeOf } from "@/lib/local/place";
import { bodyOf } from "@/lib/local/paid";
import { addBusiness, listBusinesses, listRuns } from "@/lib/local/store";
import type { Place } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property") ?? "";
  if (!property) return NextResponse.json({ error: "property is required" }, { status: 400 });
  const businesses = await listBusinesses(property);
  // Each business's latest finished summary of each kind, what it has cost and how many runs, for the list page.
  const summaries: Record<string, { latest: Record<string, Record<string, unknown> | null>; spent: number; runs: number; lastAt: string | null }> = {};
  for (const b of businesses) {
    const runs = await listRuns(b.id);
    const latest: Record<string, Record<string, unknown> | null> = {};
    for (const r of runs) if (r.status === "done" && !(r.kind in latest)) latest[r.kind] = r.summary;
    summaries[b.id] = { latest, spent: runs.reduce((sum, r) => sum + (r.cost ?? 0), 0), runs: runs.length, lastAt: runs[0]?.createdAt ?? null };
  }
  return NextResponse.json({ businesses, summaries });
}

/** A Place sent back by the page: only its own fields, checked. */
function placeFrom(v: unknown): Place | null {
  const p = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!p || typeof p.cid !== "string" || typeof p.name !== "string") return null;
  // Read through placeOf so every field is the right type, then keep the page's tidy name.
  const place = placeOf({
    cid: p.cid, title: p.name, place_id: p.placeId, category: p.category, additional_categories: p.categories, address: p.address,
    address_info: { city: p.city, region: p.region, country_code: p.countryCode }, latitude: p.lat, longitude: p.lng,
    rating: { value: p.rating, votes_count: p.reviews }, phone: p.phone, url: p.url, domain: p.domain, is_claimed: p.claimed,
    total_photos: p.photos, price_level: p.priceLevel,
  });
  return place && { ...place, openNow: typeof p.openNow === "string" ? p.openNow : null };
}

export async function POST(req: Request) {
  const body = await bodyOf(req);
  const property = typeof body.property === "string" ? body.property.trim() : "";
  const place = placeFrom(body.place);
  if (!property) return NextResponse.json({ error: "property is required" }, { status: 400 });
  if (!place) return NextResponse.json({ error: "place is required" }, { status: 400 });
  if (place.lat === null || place.lng === null) return NextResponse.json({ error: "no_location", message: "Google didn't give this place a location, so it can't be scanned. Pick another result." }, { status: 400 });
  const keywords = Array.isArray(body.keywords) ? body.keywords.filter((k): k is string => typeof k === "string" && !!k.trim()).map((k) => k.trim().slice(0, 120)).slice(0, 50) : [];
  const business = await addBusiness(property, place, { locationName: typeof body.locationName === "string" ? body.locationName : null, keywords });
  if (!business) return NextResponse.json({ error: "Couldn't save it: the database isn't ready." }, { status: 503 });
  return NextResponse.json({ business });
}
