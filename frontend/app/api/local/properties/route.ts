/**
 * GET /api/local/properties: the user's Search Console sites, each with the Google Analytics 4 property
 * that measures it (matched by its web stream's host, as the app's Analytics pages match it), for adding a
 * business from one of them. Free and read-only. `analytics` says why no site has one when Analytics
 * can't be read at all (no scope, API off …); the list itself is the property picker's own.
 */
import { NextResponse } from "next/server";
import { listProperties } from "@/lib/gsc/service";
import { GA_MESSAGES, hostOfProperty } from "@/lib/local/website";
import { gaFor, gaLinks } from "../website/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let list;
  try {
    list = await listProperties();
  } catch (err) {
    return NextResponse.json({ connected: false, properties: [], error: "sites_unavailable", message: `Your sites couldn't be listed: ${String((err as Error).message).slice(0, 160)}` }, { status: 503 });
  }
  const links = list.connected ? await gaLinks().catch(() => ({ ok: false as const, reason: "error" as const })) : null;
  const properties = list.properties.map((p) => {
    const ga = links ? gaFor(links, p.siteUrl) : "not_connected";
    return { siteUrl: p.siteUrl, displayName: p.displayName, host: hostOfProperty(p.siteUrl), ga: typeof ga === "string" ? null : ga };
  });
  const analytics = !links ? null : links.ok ? { ok: true } : { ok: false, reason: links.reason, message: ("message" in links && links.message) || GA_MESSAGES[links.reason] };
  return NextResponse.json({ connected: list.connected, properties, analytics }, { headers: { "Cache-Control": "no-store" } });
}
