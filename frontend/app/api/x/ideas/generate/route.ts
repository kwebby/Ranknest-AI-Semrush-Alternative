/**
 * Generate post ideas for one profile.
 *
 * The generation itself — live tracker posts, the profile's own writing, the measured structural
 * findings, one completion — lives in lib/x/ideas.ts, so AI chat's x_ideas tool runs the very
 * same thing in-process. This route keeps the page's request and response shapes, and adds only `paid`
 * (lib/x/paid) to a run that worked.
 *
 * POST /api/x/ideas/generate  { property, kinds?: ("post"|"thread"|"video")[], count?, model? }
 */

import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { noDatabase } from "@/lib/x/http";
import { IdeaGenerationError, ideasJob, type IdeasInput } from "@/lib/x/ideas";
import { ideasPrice, noAiYet } from "@/lib/x/jobs/price";
import { getProfile } from "@/lib/x/profiles";
import { placeOf, respond } from "@/lib/x/paid";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  // A page on another site must not be able to start AI runs (which may spend the user's own
  // plan): lib/http/sameOrigin. Every in-app caller sends JSON from the same origin.
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as { property?: string; approval?: unknown } & Partial<Pick<IdeasInput, "kinds" | "count" | "model">>;
  const { property, kinds, count, model } = body;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const down = await noDatabase();
  if (down) return down;
  // What can be said for free comes before the price question, as these answers always have.
  if (!(await getProfile(property))) return NextResponse.json({ error: "profile not found" }, { status: 404 });
  if (await noAiYet(model)) return NextResponse.json({ error: "no_ai", message: "No AI provider configured. Add an OpenAI or OpenRouter key in Settings." }, { status: 400 });
  const price = await ideasPrice(property, { liveTrackers: true, model });
  const approval = typeof body.approval === "string" ? body.approval : null;
  const got = await ideasJob(property, { kinds, count, model }, { place: placeOf(req), signal: req.signal, price, approval });
  if (!got.ok) {
    if (!(got.error instanceof IdeaGenerationError)) return respond(got);
    // Anything it had bought is still kept, and /api/x/paid says so.
    const { code, status, message } = got.error;
    return NextResponse.json(code === "profile_not_found" ? { error: "profile not found" } : { error: code, message }, { status });
  }
  if (got.answer.status >= 400) return respond(got);
  const { ideas, generated, signalsUsed, usd, population } = got.answer.body;
  return respond({ ...got, answer: { status: got.answer.status, body: { ideas, generated, signalsUsed, usd, population } } });
}
