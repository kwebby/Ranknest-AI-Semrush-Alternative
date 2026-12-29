/**
 * What the business's own website says, from its Knowledge Base (lib/local/kb.ts). Free: read on this
 * computer, nothing is sent anywhere.
 *
 * GET ?business=<id>: the NAP check, the business's name, address and phone on Google Maps against its
 * website's pages: { kb, note, fields: [{ field, google, status: "found" | "different" | "missing" | null,
 * url, seen, pages }] }. `kb` is null (and every status null) when there's no Knowledge Base for the
 * business's website or its property; `note` says so in a sentence, and which site was read.
 */
import { NextResponse } from "next/server";
import { napCheck } from "@/lib/local/kb";
import { getBusiness } from "@/lib/local/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const business = await getBusiness(new URL(req.url).searchParams.get("business") ?? "");
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const report = await napCheck(business);
  return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
}
