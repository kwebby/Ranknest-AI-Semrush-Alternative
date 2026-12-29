/**
 * GET ?lat=&lng=&km= streets, parks and water around a point (OpenStreetMap via Overpass, cached in the
 * data folder). Free. When the street map can't be had, the layer is empty and says why; the page still
 * draws its rings and pins.
 */
import { NextResponse } from "next/server";
import { streetsAround } from "@/lib/local/streets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const lat = Number(q.get("lat")), lng = Number(q.get("lng")), km = Number(q.get("km") ?? 3);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 85 || Math.abs(lng) > 180) {
    return NextResponse.json({ error: "lat and lng are required" }, { status: 400 });
  }
  const layer = await streetsAround(lat, lng, Number.isFinite(km) && km > 0 ? km : 3);
  return NextResponse.json(layer, { headers: { "Cache-Control": layer.source === "osm" ? "private, max-age=86400" : "no-store" } });
}
