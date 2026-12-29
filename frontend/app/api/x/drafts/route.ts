/**
 * Drafts — the planner's content.
 *
 * A draft's `scheduledAt` is an INTENTION, not a job. X has no scheduling API and this app has
 * no server, so nothing fires on its own; the slot exists so the user can see their week.
 *
 * GET    /api/x/drafts?property=…[&id=…]   the list, or one draft: { draft } (null when it's not there)
 * POST   /api/x/drafts   a draft, with `create` or `expect` as in lib/x/profiles saveDraft. When one
 *        of those doesn't apply, nothing is saved: 409 "changed" with the draft as it is now, or 404 "gone".
 * DELETE /api/x/drafts?id=…
 */

import { NextResponse } from "next/server";
import { listDrafts, getDraft, saveDraft, deleteDraft } from "@/lib/x/profiles";
import { failed, noDatabase, UUID_RE } from "@/lib/x/http";
import { forgetXDraft, recordXDraft } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const property = query.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const id = query.get("id");
  if (id === null) return NextResponse.json({ drafts: await listDrafts(property) });
  // One draft, whatever its place in the list. "Not there" and "can't look" must never be confused.
  try {
    const down = await noDatabase();
    if (down) return down;
    const draft = UUID_RE.test(id) ? await getDraft(id) : null;
    return NextResponse.json({ draft: draft?.property === property ? draft : null });
  } catch (err) {
    return failed(err);
  }
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Parameters<typeof saveDraft>[0];
  if (!b?.property) return NextResponse.json({ error: "property required" }, { status: 400 });
  if (b.id && !UUID_RE.test(b.id)) return NextResponse.json({ error: "bad id", message: "That isn't a draft." }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    // The row as it was, so the Brain can tell a reschedule from an edit or a publish.
    const before = b.id ? await getDraft(b.id).catch(() => null) : null;
    const draft = await saveDraft(b);
    if (draft) {
      recordXDraft(draft, before);
      return NextResponse.json({ draft });
    }
    const now = b.id ? await getDraft(b.id) : null;
    return now && now.property === b.property
      ? NextResponse.json({ error: "changed", message: "This draft was changed somewhere else, so yours isn't saved.", draft: now }, { status: 409 })
      : NextResponse.json({ error: "gone", message: "This draft was deleted, so nothing was saved." }, { status: 404 });
  } catch (err) {
    return failed(err);
  }
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    const property = await deleteDraft(id);
    if (property) forgetXDraft(property, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
