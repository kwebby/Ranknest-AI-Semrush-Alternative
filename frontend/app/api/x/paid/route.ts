/**
 * X Master's paid work, for its pages (lib/x/paid). Nothing here ever pays for anything.
 *
 * GET  /api/x/paid?property=…     what's running, what stopped, and results that no page has taken
 * POST /api/x/paid { property, id, action }
 *        open     the result, for one page at a time
 *        taken    the page has the result safely
 *        finish   finish a stopped one with only what it had already bought
 *        dismiss  the user doesn't want it
 */

import { NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { failed, noDatabase } from "@/lib/x/http";
import { workFor } from "@/lib/x/jobs/finish";
import { dropPaid, finishPaid, openPaid, paidJobs, respond, takePaid } from "@/lib/x/paid";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  try {
    return NextResponse.json({ jobs: await paidJobs(property) });
  } catch (err) {
    return failed(err);
  }
}

export async function POST(req: Request) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const b = (await req.json().catch(() => ({}))) as { property?: string; id?: string; action?: string };
  if (!b.property || !b.id) return NextResponse.json({ error: "property and id required" }, { status: 400 });
  const gone = () => NextResponse.json({ error: "gone", message: "That isn't here any more." }, { status: 404 });
  try {
    if (b.action === "open") {
      const got = await openPaid(b.property, b.id);
      return got ? respond(got) : NextResponse.json({ error: "not_ready", message: "Another window has this, or it isn't here any more." }, { status: 409 });
    }
    if (b.action === "taken") return (await takePaid(b.property, b.id)) ? NextResponse.json({ ok: true }) : gone();
    if (b.action === "dismiss") return (await dropPaid(b.property, b.id)) ? NextResponse.json({ ok: true }) : gone();
    if (b.action === "finish") {
      const down = await noDatabase();
      if (down) return down;
      const got = await finishPaid(b.property, b.id, workFor);
      return got ? respond(got) : gone();
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (err) {
    return failed(err);
  }
}
