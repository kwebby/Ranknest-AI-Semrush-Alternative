/**
 * The owner's reply drafts for a business's own reviews.
 *
 *   POST   { business, cid, reviewId }                  drafts a reply with the user's AI (one request, no tools)
 *   PUT    { business, cid, reviewId, text?, replied? } saves the user's edit, or marks it replied on Google
 *   DELETE { business, cid, reviewId }                  discards the draft
 *
 * The review is read from what was pulled, never from the request, so a page can't hand the AI other words. Drafts
 * live in <data>/local-review-drafts.json (lib/local/reviews/drafts.ts). Nothing is posted anywhere: posting is the
 * user pasting the reply on Google.
 */
import { NextResponse } from "next/server";
import { isPlanError, planErrorStatus } from "@/lib/ai/plans";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { bodyOf } from "@/lib/local/paid";
import { getBusiness } from "@/lib/local/store";
import type { LocalBusiness } from "@/lib/local/types";
import { deleteDraft, markReplied, saveDraft } from "@/lib/local/reviews/drafts";
import { mergeRuns } from "@/lib/local/reviews/merge";
import { draftKey } from "@/lib/local/reviews/reply";
import { pullsOf } from "@/lib/local/reviews/service";
import { NoAiError, writeReply } from "@/lib/local/reviews/writer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

type Target = { ok: false; refusal: NextResponse } | { ok: true; business: LocalBusiness; cid: string; reviewId: string; key: string };

/** The business and the review's key, or the reply that says what's wrong. Only the business's own reviews. */
async function target(body: Record<string, unknown>): Promise<Target> {
  const id = text(body.business, 80), cid = text(body.cid, 40), reviewId = text(body.reviewId, 200);
  if (!id || !cid || !reviewId) return { ok: false, refusal: NextResponse.json({ error: "bad_request", message: "Which review?" }, { status: 400 }) };
  const business = await getBusiness(id);
  if (!business) return { ok: false, refusal: NextResponse.json({ error: "not_found", message: "That business isn't there any more." }, { status: 404 }) };
  if (cid !== business.cid) return { ok: false, refusal: NextResponse.json({ error: "not_yours", message: "Only the business's own reviews can be answered." }, { status: 400 }) };
  return { ok: true, business, cid, reviewId, key: draftKey(cid, reviewId) };
}

export async function POST(req: Request) {
  // A page on another site must not be able to start AI runs (which may spend the user's own plan).
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const t = await target(await bodyOf(req));
  if (!t.ok) return t.refusal;
  const { runs } = await pullsOf(t.business.id);
  const own = mergeRuns(runs, t.business.cid).find((s) => s.own);
  const review = own?.reviews.find((r) => r.id === t.reviewId);
  if (!review) return NextResponse.json({ error: "not_found", message: "That review isn't among the ones pulled." }, { status: 404 });
  try {
    const { text: reply, model } = await writeReply(t.business, review, req.signal);
    const draft = await saveDraft(t.business.id, t.key, { text: reply, model, edited: false });
    return NextResponse.json({ key: t.key, draft });
  } catch (err) {
    if (err instanceof NoAiError) return NextResponse.json({ error: "no_ai", message: err.message }, { status: 400 });
    if (isPlanError(err)) return NextResponse.json({ error: "plan", message: err.message }, { status: planErrorStatus(err) });
    return NextResponse.json({ error: "ai", message: `The AI couldn't write it: ${(err as Error).message.slice(0, 200)}` }, { status: 502 });
  }
}

export async function PUT(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = await bodyOf(req);
  const t = await target(body);
  if (!t.ok) return t.refusal;
  let draft = null;
  if (typeof body.text === "string") draft = await saveDraft(t.business.id, t.key, { text: body.text, edited: true });
  if (typeof body.replied === "boolean") draft = await markReplied(t.business.id, t.key, body.replied);
  return draft ? NextResponse.json({ key: t.key, draft }) : NextResponse.json({ error: "bad_request", message: "Nothing to save." }, { status: 400 });
}

export async function DELETE(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const t = await target(await bodyOf(req));
  if (!t.ok) return t.refusal;
  await deleteDraft(t.business.id, t.key);
  return NextResponse.json({ ok: true, key: t.key });
}
