/**
 * What is indexed, and what is not.
 *
 * "Indexed" is computed from the brain (kb_pages) rather than from a status flag, because a
 * flag drifts and the entire purpose of this list is to tell the user the truth about their
 * own data.
 */

import { NextResponse } from "next/server";
import { xData } from "@/lib/x/data-provider";
import { indexationList } from "@/lib/x/profiles";
import { getKbStats } from "@/lib/kb/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const items = await indexationList(property);
  // Without live X data, an account with no posts isn't waiting for anything that could happen.
  const live = !!(await xData());
  const waiting = items.filter((i) => !i.indexed && (live || i.kind !== "account"));
  return NextResponse.json({
    items,
    stats: await getKbStats(property),
    summary: {
      total: items.length,
      indexed: items.filter((i) => i.indexed).length,
      pending: waiting.length,
    },
  });
}
