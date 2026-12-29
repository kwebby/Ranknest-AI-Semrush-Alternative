/**
 * Live posts for a tracker preview, WITHOUT indexing them.
 *
 * Deliberately separate from /api/x/index: looking at what an account posted today should not
 * silently write them all into the brain and bill for embeddings. Previewing is a read;
 * indexing is a decision.
 *
 * GET /api/x/preview?handle=…&limit=10       recent posts by an account
 * GET /api/x/preview?topic=…&limit=10        recent posts matching a topic
 */

import { NextResponse } from "next/server";
import { noXData } from "@/lib/x/http";
import { previewWork, type PreviewInput } from "@/lib/x/jobs/reading";
import { paidJob, placeOf, respond } from "@/lib/x/paid";
import { readingOf } from "@/lib/x/people";
import { xData } from "@/lib/x/data-provider";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const handle = (url.searchParams.get("handle") ?? "").replace(/^@/, "").trim().toLowerCase();
  const topic = (url.searchParams.get("topic") ?? "").trim();

  if (!handle && !topic) {
    return NextResponse.json({ error: "handle or topic required" }, { status: 400 });
  }
  const off = await noXData();
  if (off) return off;
  const x = (await xData())!;
  // As many as will be shown: each one that's read can cost money.
  const limit = Math.min(Math.max(Math.round(Number(url.searchParams.get("limit") ?? 10)) || 10, handle ? x.pages.minPosts : x.pages.minSearch), 20);
  const input: PreviewInput = handle ? { handle, limit } : { topic, limit };
  const finish: PreviewInput = { ...input, reading: readingOf(x) };
  return respond(await paidJob({
    kind: "preview", property: url.searchParams.get("property") ?? "", input, finish, label: `Preview of ${handle ? `@${handle}` : topic}`,
    place: placeOf(req), signal: req.signal, work: (pay) => previewWork(finish, pay),
  }));
}
