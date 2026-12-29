/**
 * Index one X account: pull recent posts, store the numeric facts, and put the text into the brain.
 *
 * POST /api/x/index  { property, handle, limit? }   limit: how many posts to ask for, up to 100
 *
 * Two writes on purpose. `x_posts` holds metrics you must sort and filter on (a vector index
 * cannot answer "my top 10 by views"); `kb_pages`/`kb_chunks` holds the text the generator
 * retrieves from. Losing either one loses half the product.
 *
 * Reading by handle needs an X data provider (lib/x/data-provider). Posts someone pastes or uploads go
 * through /api/x/samples instead, and end up in the same two places.
 */

import { NextResponse } from "next/server";
import { noDatabase, noXData } from "@/lib/x/http";
import { postsWork } from "@/lib/x/jobs/reading";
import { paidJob, placeOf, respond } from "@/lib/x/paid";
import { readingOf } from "@/lib/x/people";
import { xData } from "@/lib/x/data-provider";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    property?: string; handle?: string; limit?: number;
  };
  const property = body.property;
  const handle = (body.handle ?? "").replace(/^@/, "").trim();
  if (!property || !handle) {
    return NextResponse.json({ error: "property and handle required" }, { status: 400 });
  }
  const down = (await noXData()) ?? (await noDatabase());
  if (down) return down;
  const x = (await xData())!;
  const limit = Math.min(Math.max(Math.round(Number(body.limit ?? 50)) || 50, x.pages.minPosts), 100);
  const input = { handle: handle.toLowerCase(), limit };
  const finish = { ...input, reading: readingOf(x) };
  return respond(await paidJob({
    kind: "posts", property, input, finish, label: `@${handle}'s latest posts`, place: placeOf(req), signal: req.signal,
    work: (pay) => postsWork(property, finish, pay),
  }));
}
