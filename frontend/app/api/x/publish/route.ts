/**
 * Mark drafts as published, and index them.
 *
 * This closes the loop. A post the user actually sent is the strongest signal of their real
 * voice — stronger than anything scraped, because they chose every word — so publishing writes
 * it into the same brain the generator retrieves from. Without this the tool keeps learning
 * from its own back catalogue and never from what the user decided to keep.
 *
 * POST /api/x/publish  { property, ids?: string[], day?: "2026-08-31" }
 *
 * `day` marks everything scheduled that day, which is the "mark the day done" action — closing
 * a day one post at a time is the kind of chore people simply stop doing.
 *
 * Only a draft's status changes, never its words or its time, so an edit saved while this indexes is
 * kept. `missed` is how many couldn't be changed, because they'd been deleted meanwhile.
 */

import { NextResponse } from "next/server";
import { getDraft, listDrafts, setDraftPublished } from "@/lib/x/profiles";
import type { XDraft } from "@/lib/x/types";
import { failed, noDatabase, UUID_RE } from "@/lib/x/http";
import { publishWork } from "@/lib/x/jobs/own";
import { paidJob, respond } from "@/lib/x/paid";
import { recordXDraft } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    property?: string;
    ids?: string[];
    day?: string;
    /** Set false to un-publish (mistakes happen, and the row should go back to draft). */
    published?: boolean;
  };
  const property = body.property;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  try {
    return (await noDatabase()) ?? (await mark(property, body));
  } catch (err) {
    return failed(err);
  }
}

async function mark(property: string, body: { ids?: string[]; day?: string; published?: boolean }): Promise<NextResponse> {
  const wanted = new Set((body.ids ?? []).filter((id) => typeof id === "string" && UUID_RE.test(id)));
  // Chosen ones are looked up by id, however old they are.
  const all = body.ids?.length
    ? (await Promise.all([...wanted].map(getDraft))).filter((d) => d?.property === property) as XDraft[]
    : await listDrafts(property, 500);
  const targets = all.filter((d) => {
    if (body.ids?.length) return true;
    if (!body.day) return false;
    const when = d.scheduledAt;
    if (!when) return false;
    return new Date(when).toDateString() === new Date(body.day).toDateString();
  });

  if (!targets.length) {
    const message = body.ids?.length ? "Nothing was changed, because that draft isn't there any more." : "Nothing to mark.";
    return NextResponse.json({ error: "nothing", published: 0, indexed: 0, message }, { status: 404 });
  }

  const publishing = body.published !== false;

  // Un-publishing only moves status back; it deliberately leaves the indexed copy alone,
  // because the text was still written by the user and is still a true voice sample.
  if (!publishing) {
    let unpublished = 0;
    for (const d of targets) {
      const after = await setDraftPublished(d.id, property, false);
      if (after) unpublished++;
      recordXDraft(after, d);
    }
    return NextResponse.json({ published: 0, unpublished, indexed: 0, missed: targets.length - unpublished });
  }

  // Each draft is its own paid job. Two windows marking some of the same drafts at once still pay for each
  // one only once.
  let published = 0;
  let indexed = 0;
  let search: unknown = null;
  let note: unknown = null;
  for (const d of targets) {
    const input = { id: d.id };
    const got = await paidJob({ kind: "publish", property, input, label: `#${d.seq} ${d.title ?? "Untitled"}`, place: `publish ${d.id}`, work: (pay) => publishWork(property, input, pay) });
    if (!got.ok || got.answer.status >= 400) {
      if (!published) return respond(got);
      const why = ((await respond(got).json()) as { message?: string }).message;
      return NextResponse.json({ published, missed: targets.length - published, indexed, search, note, message: `Marked ${published} published. The rest weren't: ${why}`, stopped: true });
    }
    const did = got.answer.body as { published: number; indexed: number; search?: string; note?: string | null };
    published += did.published;
    indexed += did.indexed;
    if (did.indexed) ({ search = search, note = note } = did);
  }

  return NextResponse.json({ published, missed: targets.length - published, indexed, search, note });
}
