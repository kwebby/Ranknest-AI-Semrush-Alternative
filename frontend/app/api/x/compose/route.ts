/**
 * Write post, thread or video-script content from a source.
 *
 * The left rail of the composer is really one operation with different inputs: take a URL, a
 * YouTube video, a pasted document, an existing idea, a template skeleton, or nothing at all,
 * and turn it into something this account would actually post. So it is one endpoint rather
 * than four, with `source` deciding where the raw material comes from.
 *
 * Whatever the source, the account's own voice is retrieved from its brain and the corpus's
 * structural findings are passed as constraints — never as promises, because they describe
 * posts that already performed.
 *
 * POST /api/x/compose
 *   { property, mode: "post"|"thread"|"video", source: "url"|"youtube"|"document"|"brain"|"idea"|"template",
 *     url?, text?, seed?, parts?, model? }
 */

import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { noDatabase } from "@/lib/x/http";
import { noAiYet, writingPrice } from "@/lib/x/jobs/price";
import { writeInput, writeWork } from "@/lib/x/jobs/write";
import { paidJob, placeOf, respond } from "@/lib/x/paid";
import { getProfile } from "@/lib/x/profiles";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. Every in-app caller sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> & { property?: string };
  const { property } = body;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  // Without it, every profile looks like one that isn't there.
  const down = await noDatabase();
  if (down) return down;
  const input = writeInput(body);
  const label = `${input.mode === "video" ? "Video script" : input.mode === "thread" ? "Thread" : "Post"}${input.seed ? ` about ${input.seed}` : input.url ? ` from ${input.url}` : ""}`;
  // What can be said for free comes before the price question.
  if (!(await getProfile(property))) return NextResponse.json({ error: "profile not found", message: "This profile isn't here any more." }, { status: 404 });
  if (await noAiYet(input.model)) return NextResponse.json({ error: "no_ai", message: "No AI provider configured. Add an OpenAI or OpenRouter key in Settings." }, { status: 400 });
  const price = await writingPrice({ source: input.source, model: input.model });
  const approval = typeof body.approval === "string" ? body.approval : null;
  return respond(await paidJob({ kind: "write", property, input, label, place: placeOf(req), signal: req.signal, price, approval, work: (pay) => writeWork(property, input, pay) }));
}
