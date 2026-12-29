/**
 * What is actually in the brain, as a browsable list.
 *
 * The Index page previously showed what you ADDED (accounts, uploads) but not what came out the
 * other side. Those are different questions — an account can be tracked with nothing indexed,
 * and a single PDF can become forty chunks — and "why can it not find that thing I added" is
 * only answerable from this side.
 *
 * GET /api/x/sources?property=…&q=…&kind=…&limit=&offset=&sort=source|kind|chunks|words|indexed|used&dir=asc|desc
 */

import { NextResponse } from "next/server";
import { listKbSources } from "@/lib/kb/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const property = url.searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });

  const res = await listKbSources(property, {
    search: url.searchParams.get("q") ?? undefined,
    kind: url.searchParams.get("kind") ?? undefined,
    limit: Number(url.searchParams.get("limit") ?? 20),
    offset: Number(url.searchParams.get("offset") ?? 0),
    // Checked against a fixed list in listKbSources; an unknown value is the default order.
    sort: url.searchParams.get("sort") ?? undefined,
    dir: url.searchParams.get("dir") ?? undefined,
  });
  return NextResponse.json(res);
}
