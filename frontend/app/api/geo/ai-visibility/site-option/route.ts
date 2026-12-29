import { type NextRequest, NextResponse } from "next/server";
import { siteToChange } from "@/lib/gsc/requestSite";
import { countsMain, isSubdomainSite, mainDomainOf, plainHost } from "@/lib/geo/owns";
import { setCountsMain } from "@/lib/geo/siteOption";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a site's option says: a subdomain site can also count its main domain's citations (lib/geo/owns.ts). */
const answer = (property: string) => {
  const site = plainHost(property);
  const subdomain = isSubdomainSite(site);
  return { site, subdomain, main: subdomain ? mainDomainOf(site) : null, countMain: subdomain && countsMain(site) };
};

/** GET ?property=… → { site, subdomain, main, countMain }. Free, and only reads. */
export async function GET(req: NextRequest) {
  const property = String(req.nextUrl.searchParams.get("property") ?? "");
  if (!plainHost(property)) return NextResponse.json({ error: "no_property", message: "No site was named." }, { status: 400 });
  return NextResponse.json(answer(property), { headers: { "Cache-Control": "no-store" } });
}

/** POST { property, countMain } → the option, saved. Only for a subdomain site this Google account has. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { property?: unknown; countMain?: unknown };
  if (typeof body.countMain !== "boolean") return NextResponse.json({ error: "bad_request", message: "Say whether to count the main domain." }, { status: 400 });
  const { property, refused } = await siteToChange(body.property);
  if (refused) return refused;
  if (!isSubdomainSite(property)) return NextResponse.json({ error: "not_a_subdomain", message: "Only a subdomain site has this option." }, { status: 400 });
  try {
    await setCountsMain(property, body.countMain);
  } catch {
    return NextResponse.json({ error: "not_saved", message: "The option couldn't be saved. Nothing changed. Try again." }, { status: 503 });
  }
  return NextResponse.json(answer(property));
}
